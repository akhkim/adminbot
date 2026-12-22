// Who may see which surface, in one table.
//
// Three roles, ordered least to most privileged. `anonymous` is a real role rather than the
// absence of one: the Control UI opens without a session, and the two surfaces reachable that way
// (the reimbursement assistant and the deadline board) are declared here like everything else, so
// "what can a visitor see" is answered by reading one table instead of by tracing render guards.
//
// This is a visibility contract, not a security boundary. The AdminBot service re-checks every
// privileged route against the authenticated session (`requireMemberPrivileged` in
// mock-service.ts), and the gateway rejects the shared service principal on approval routes. A
// hidden tab is a UI affordance; the server is what actually says no.

import type { Tab } from "../navigation.ts";

export const ACCESS_ROLES = ["anonymous", "member", "admin"] as const;

export type AccessRole = (typeof ACCESS_ROLES)[number];

function rank(role: AccessRole): number {
  return ACCESS_ROLES.indexOf(role);
}

// AdminBot privilege levels that carry governance rights: `admin`, and `maintainer` above it.
// A maintainer sees exactly what an admin sees -- like the head professor (ViewerIdentity below),
// they are a particular admin rather than a rung of their own, so every `role === "admin"` test
// keeps reading true for them. What sets them apart (moving sign-in emails, granting privilege,
// merging and deleting people, "view as") is enforced by the service; `isMaintainerPrivilegeLevel`
// only decides whether those controls are shown. The retired `core_member` tier used to sit here
// too — its access grants folded into `member`, its governance rights did not.
const ADMIN_PRIVILEGE_LEVELS = new Set(["admin", "maintainer"]);

/** Whether a raw privilege level gets the admin view (admins and maintainers). */
export function isAdminPrivilegeLevel(level: unknown): boolean {
  return typeof level === "string" && ADMIN_PRIVILEGE_LEVELS.has(level);
}

/** Whether a raw privilege level holds the maintainer-only powers. */
export function isMaintainerPrivilegeLevel(level: unknown): boolean {
  return level === "maintainer";
}

export function resolveAccessRole(params: {
  signedIn: boolean;
  privilegeLevel: string | null;
  // A live gateway connection with no member session is the break-glass operator path: whoever
  // holds a gateway credential already has full RPC access, so hiding tabs from them would be
  // theatre. It stays an admin view, exactly as it was before visitors could get in at all.
  gatewayConnected?: boolean;
}): AccessRole {
  if (!params.signedIn) {
    return params.gatewayConnected ? "admin" : "anonymous";
  }
  return ADMIN_PRIVILEGE_LEVELS.has(params.privilegeLevel ?? "") ? "admin" : "member";
}

// Minimum role each tab needs. Every tab is listed: a new tab has to state its audience here or
// the type check fails, so adding a surface can never silently expose it to visitors.
const TAB_MINIMUM_ROLE: Record<Tab, AccessRole> = {
  // Open to visitors: four of the General Tools group. None of the four is about the lab's own
  // people. The reimbursement assistant is self-scoped -- it only ever sees what the person in
  // front of it typed -- the deadline board and the opportunities board are bundled public
  // snapshots that need no gateway at all, and the conference-paper search ranks a published
  // programme against text the visitor typed. Nothing here is filtered by who is looking, which is
  // the test for whether a surface needs an account.
  adminbotReimbursements: "anonymous",
  adminbotDeadlines: "anonymous",
  adminbotOpportunities: "anonymous",
  adminbotConferencePapers: "anonymous",
  // A review of a zip the viewer uploads, run on the AdminBot host and handed back as files. Full
  // members only (canAccessTab below): each review is a paid run of model calls, and the service
  // refuses trial members and external collaborators on every /papermentor route regardless.
  adminbotPaperMentor: "member",

  // Members. The roster is lab-internal but not a governance surface.
  adminbotMembers: "member",
  adminbotArrReviewers: "member",
  // Names and counts from the lab's own CVs, for the whole lab to read -- it replaces a list kept in
  // the meeting doc. The service never sends a talk title or a CV with it.
  adminbotTalkLeaderboard: "member",
  // Every member has a schedule page, but it is only ever their own: holidays, courses, other jobs
  // and the note they wrote for the admins are planning data for the people who plan, so reading
  // someone else's is an admin act. The tab is member-level because your own schedule is yours; the
  // service strips the schedule fields from every other member's record on the way out
  // (adminBotScheduleMemberFields), and writing was already restricted to your own record.
  adminbotTimeAvailability: "member",
  // Recordings of the lab's own meetings, for the lab's own members. The tab is member-level
  // because the recording and the summary are what someone who missed the meeting came for; the
  // attendance roster inside it is not, and the service hands a member only their own line and a
  // headcount (listMeetingsPageForMember). Reading who else was there is an admin act.
  adminbotMeetings: "member",
  // Each of the three request forms starts a request made in the viewer's own name, so each needs
  // an account behind it -- a visitor has no identity for AdminBot to route the signature, the
  // letter or the meeting back to.
  adminbotSignatures: "member",
  adminbotRecLetters: "member",
  adminbotMeetingRequests: "member",
  // Chat is retired: members use the pages and Slack instead, and it no longer sits in anyone's
  // sidebar (app-render). It stays admin-level only so the Sessions and Cron views can still open a
  // run's transcript; a member who follows an old /chat link lands on their dashboard.
  chat: "admin",
  // Nothing behind it yet; member-level so the placeholder sits with the tools it will join.
  // Home for anyone signed in. Every card on it is gated on the viewer's own role, so the page
  // never needs privilege beyond having an account.
  dashboard: "member",
  // Your own record and your own work. Both are scoped to the viewer, so neither needs privilege
  // beyond having an account.
  profile: "member",
  // The viewer's own onboarding checklist, which arrives inside their own member session and is
  // marked done against their own record. Nothing on it reads another member.
  gettingStarted: "member",
  // A guide to the CLI plus the viewer's own sign-in state. Lab-wide CLI numbers on it come from
  // the admin-only /usage/adoption read, which the server refuses for everyone else.
  adminbotCli: "member",
  myWork: "member",
  // Lab Sharing is the collaboration surface for every member -- ask for help, answer invites,
  // browse open projects. No data on it requires operator privilege.
  labSharing: "member",
  // Upcoming events, who is going and who is nearby, and opt-in location sharing between members.
  // Full members only (see canAccessTab below): it shows who is going where, and the service
  // refuses trial members and external collaborators on every /events and /travel route regardless
  // of this entry.
  events: "member",

  // Everything else is an operator or governance surface.
  // Active Papers is the lab-wide pipeline across every author, not the viewer's own work -- that
  // is My Work, which stays member-visible and is scoped to them.
  adminbotPapers: "admin",
  // Every member's projects at once. Admin-only, and GET /lab/projects refuses anyone else on its
  // own, so hiding the tab is only the courtesy, not the check.
  adminbotLabProjects: "admin",
  adminbotWorkshopNudges: "admin",
  adminbot: "admin",
  adminbotRegistrations: "admin",
  adminbotBadges: "admin",
  // Everybody's completeness at once, which is a governance read; the service re-checks it.

  adminbotProfileOverview: "admin",
  // Everybody's browsing at once, which is the lab's data and not one member's. The service gates
  // the read as well -- this only decides whether the tab is offered.
  adminbotTabUsage: "admin",
  // Everybody's errors, with the names of who hit them. The service gates the read as well.
  adminbotErrorLog: "admin",
  // Every member's requests, and the automation runs. The service gates the reads as well.
  adminbotApiUsage: "admin",
  // Everything on it is an admin read already -- the letter queue, the roster's adoption, everyone's
  // timelines. It is the same data with the "what is waiting on me" question asked of it.
  adminbotProfessor: "admin",
  adminbotOnboarding: "admin",
  adminbotSettings: "admin",
  adminbotAnnouncements: "admin",
  // Reads the lab calendar and spends model time on drafting, and every button on it files a
  // governance-gated action. Admin, and the service re-checks both routes independently.

  adminbotCalendar: "admin",
  // Names every paper in the lab against its funding case, including the ones no section
  // claims. That is a governance read about the lab as a whole, not about the viewer.
  adminbotGrantReport: "admin",
  adminbotMailingList: "admin",
  activity: "admin",
  agents: "admin",
  aiAgents: "admin",
  appearance: "admin",
  automation: "admin",
  channels: "admin",
  communications: "admin",
  config: "admin",
  cron: "admin",
  debug: "admin",
  infrastructure: "admin",
  logs: "admin",
  mcp: "admin",
  nodes: "admin",
  overview: "admin",
  sessions: "admin",
  skills: "admin",
  usage: "admin",
};

// Tabs switched off for now: drawn in nobody's sidebar, and reachable by path only for an admin.
// The view, its routes, its workflow and its data all stay; deleting the entry turns the tab back
// on exactly as it was. Meeting Request came off on 2026-12-01 -- the lab Guidebook says where to
// ask for a meeting instead -- but admins keep the path, because the request queue lives on that
// tab and the professor digest links pending meeting requests to /meeting-requests.
export const HIDDEN_TABS: ReadonlySet<Tab> = new Set<Tab>(["adminbotMeetingRequests"]);

export function minimumRoleForTab(tab: Tab): AccessRole {
  return TAB_MINIMUM_ROLE[tab];
}

export function canAccessTab(
  tab: Tab,
  role: AccessRole,
  privilegeLevel: string | null = role,
): boolean {
  // The broad UI member role also includes trial members and external collaborators.
  if (tab === "adminbotPaperMentor" || tab === "events") {
    return (
      role !== "anonymous" && (privilegeLevel === "member" || isAdminPrivilegeLevel(privilegeLevel))
    );
  }
  if (HIDDEN_TABS.has(tab)) {
    return role === "admin";
  }
  return rank(role) >= rank(TAB_MINIMUM_ROLE[tab]);
}

// The tabs to list in navigation. A hidden tab is never listed, even for a role that may open it.
export function visibleTabsForRole(
  tabs: readonly Tab[],
  role: AccessRole,
  privilegeLevel: string | null = role,
): Tab[] {
  return tabs.filter((tab) => !HIDDEN_TABS.has(tab) && canAccessTab(tab, role, privilegeLevel));
}

/**
 * Whether the member has nothing left on their checklist.
 *
 * An empty list is not complete. The checklist is generated when a registration is approved, so a
 * member who arrived another way -- a seeded roster row, an admin-created record -- has no steps
 * and never will, and reading that as "finished" would hide a tab that was never shown a checklist
 * in the first place. Typed structurally rather than against `MemberOnboardingStep` so the access
 * table stays a leaf module with no view or session imports.
 */
export function isOnboardingComplete(
  steps: readonly { status: string }[] | undefined | null,
): boolean {
  return Boolean(steps?.length) && (steps ?? []).every((step) => step.status === "complete");
}

/**
 * The tabs to draw in navigation: what the role may reach, minus what this member has finished
 * with.
 *
 * Only Getting Started leaves this way, and only once every step is ticked. It is a checklist with
 * an end, and a tab that stays in the sidebar forever after it is finished is one more permanent
 * item competing with the ones that still want something. The page itself stays reachable at its
 * own path -- the completed list is still a record, and Lab Members shows it too -- so a bookmark
 * or a link from elsewhere does not break.
 */
export function visibleTabsForMember(
  tabs: readonly Tab[],
  role: AccessRole,
  onboardingSteps: readonly { status: string }[] | undefined | null,
  privilegeLevel: string | null = role,
  paperMentorHidden = false,
): Tab[] {
  const finished = isOnboardingComplete(onboardingSteps);
  return visibleTabsForRole(tabs, role, privilegeLevel).filter(
    (tab) =>
      (tab !== "gettingStarted" || !finished) &&
      (tab !== "adminbotPaperMentor" || !paperMentorHidden),
  );
}

// Where a role lands when it has no tab of its own choosing — a fresh visit, or a tab that is no
// longer allowed after signing out. Deliberately the least privileged surface that role can see.
export function defaultTabForRole(role: AccessRole): Tab {
  return role === "anonymous" ? "adminbotDeadlines" : "dashboard";
}

// The tab to actually render: the requested one when the role may see it, otherwise that role's
// default. Signing out mid-session lands on a permitted surface rather than an empty panel.
export function resolveAccessibleTab(
  tab: Tab,
  role: AccessRole,
  privilegeLevel: string | null = role,
  // One member's tab on some deployments; the service refuses everyone else regardless.
  paperMentorHidden = false,
): Tab {
  return canAccessTab(tab, role, privilegeLevel) &&
    !(tab === "adminbotPaperMentor" && paperMentorHidden)
    ? tab
    : defaultTabForRole(role);
}

/**
 * Who is looking, where that is more than which role they hold.
 *
 * The head professor is deliberately not a fourth entry in `ACCESS_ROLES`. That list is a ladder --
 * `canAccessTab` compares ranks -- and a `pi` rung above `admin` would be a rung nobody else can
 * see past: every `role === "admin"` test in app-render (the `viewerIsAdmin` props, the meeting
 * nudges, the announcement controls) would read false for the one person in the lab who most
 * plainly is an admin, and would do it silently. She is not a higher privilege than an admin; she
 * is a particular admin, and that is a different question from what a role answers. So it is
 * carried alongside the role rather than inside it.
 *
 * Whether she may *see* My Desk is still the role's answer and unchanged -- `adminbotProfessor` is
 * admin-visible, because everything on it is an admin read. This only decides where she starts.
 */
export type ViewerIdentity = {
  role: AccessRole;
  /** True only for the member named by `head_professor_member_id` in AdminBot settings. */
  isHeadProfessor?: boolean;
};

/** Whether this viewer is the member the settings name as head professor. */
export function isHeadProfessorViewer(params: {
  memberId?: string | null;
  headProfessorMemberId?: string | null;
}): boolean {
  const head = params.headProfessorMemberId?.trim();
  const viewer = params.memberId?.trim();
  // Both required: an unset setting must not make everybody the PI, and a viewer with no member id
  // is the break-glass gateway operator, who is an admin without being a person on the roster.
  return Boolean(head) && Boolean(viewer) && head === viewer;
}

/**
 * Where a viewer lands when they named no tab -- the root, rather than a link to a surface.
 *
 * My Desk for the head professor. It is the one page assembled around what is waiting on *her*
 * (the letter queue, the papers at her gate, the roster's timelines), so for her it is home in the
 * sense the dashboard is home for everybody else; the dashboard summarises the same queues one
 * remove further out. Nobody else's landing changes: this is the PI's own page, not a better
 * default.
 */
export function defaultTabForViewer(viewer: ViewerIdentity): Tab {
  if (viewer.isHeadProfessor && canAccessTab("adminbotProfessor", viewer.role)) {
    return "adminbotProfessor";
  }
  return defaultTabForRole(viewer.role);
}
