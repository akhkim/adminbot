// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStorageMock } from "../../../test-helpers/storage.ts";
import type { UiSettings } from "../../storage.ts";
import {
  createEmptyAdminBotDashboardData,
  createEmptyAdminBotMemberList,
  createEmptyAdminBotReimbursementState,
} from "../controllers/admin.ts";
import { createEmptyAdminBotMemberNudgeState } from "../controllers/nudges.ts";
import {
  type MemberAuthHost,
  acknowledgeOnboardingChecklist,
  beginViewAs,
  endViewAs,
  loadMemberPrivilege,
  loadRoster,
  recoverFromRejectedDeviceToken,
  resumeMemberSession,
  toggleOnboardingStep,
  signOutMember,
  submitMemberAuth,
} from "./flow.ts";
import {
  clearStoredMemberSession,
  loadStoredMemberSession,
  saveStoredMemberSession,
} from "./session.ts";

const BASE_URL = "http://127.0.0.1:8765";

beforeEach(() => {
  vi.stubGlobal("localStorage", createStorageMock());
  vi.stubGlobal("location", { hostname: "127.0.0.1" } as Location);
});

afterEach(() => {
  vi.unstubAllEnvs();
  clearStoredMemberSession();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function mockLoginAndDevice(body: unknown) {
  return vi
    .spyOn(globalThis, "fetch")
    .mockImplementation(async (input) =>
      String(input).includes("/auth/device-token")
        ? jsonResponse(200, { token: "device-tok", scopes: ["operator.read"] })
        : jsonResponse(200, body),
    );
}

function makeHost(overrides: Partial<MemberAuthHost> = {}): MemberAuthHost {
  return {
    settings: { adminBotUrl: BASE_URL } as unknown as UiSettings,
    memberEmail: "",
    memberPassword: "",
    memberPasswordConfirm: "",
    loginMode: "signin",
    memberAuthBusy: false,
    memberAuthFailure: null,
    memberFormError: null,
    loginPendingNotice: false,
    rosterMembers: [],
    rosterLoading: false,
    rosterError: null,
    rosterFilter: "",
    selectedMemberId: null,
    memberName: "",
    memberSlackUserId: "",
    memberRole: "",
    memberAffiliation: "",
    memberResearchBranch: "",
    memberResearchTopics: "",
    memberProjects: "",
    memberHoursPerWeek: "",
    memberLocation: "",
    memberTimezone: "",
    memberPersonalWebsite: "",
    memberNotes: "",
    memberPrivilegeLevel: null,
    memberId: null,
    adminBotOnboarding: null,
    adminBotOnboardingAcknowledged: true,
    adminBotOnboardingBusyStepId: null,
    adminBotOnboardingError: null,
    applySettings: vi.fn(),
    connect: vi.fn(),
    ...overrides,
  };
}

describe("loadRoster search", () => {
  it("keeps the newest search results when an older response arrives later", async () => {
    let releaseOld: ((response: Response) => void) | undefined;
    const oldResponse = new Promise<Response>((resolve) => {
      releaseOld = resolve;
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) =>
      String(input).includes("q=Ada")
        ? oldResponse
        : jsonResponse(200, { members: [{ id: "alan", name: "Alan Turing" }] }),
    );
    const host = makeHost({ rosterFilter: "Ada" });
    const first = loadRoster(host);
    host.rosterFilter = "Alan";
    await loadRoster(host);
    releaseOld?.(jsonResponse(200, { members: [{ id: "ada", name: "Ada Lovelace" }] }));
    await first;
    expect(host.rosterMembers).toEqual([{ id: "alan", name: "Alan Turing" }]);
    expect(host.rosterLoading).toBe(false);
  });
});

// Signing in must not downgrade the gateway URL the page is already configured with. AdminBot
// advertised its own loopback address, so adopting it pointed a hosted browser at port 18789 on the
// member's own machine and every sign-in ended at "disconnected (1006): no reason".
describe("gateway URL on sign-in", () => {
  const REMOTE = "wss://adminbot.tailnet.example.ts.net";

  function signedInHost() {
    return makeHost({
      memberEmail: "a@b.co",
      memberPassword: "pw",
      settings: { adminBotUrl: BASE_URL, gatewayUrl: REMOTE, token: "" } as unknown as UiSettings,
    });
  }

  it("keeps the configured URL when the service advertises loopback", async () => {
    const host = signedInHost();
    mockLoginAndDevice({
      session_token: "sess",
      expires_at: "2026-08-01T00:00:00Z",
      member: { id: "pat" },
      gateway: { url: "ws://127.0.0.1:18789" },
    });

    await submitMemberAuth(host);

    expect(host.applySettings).toHaveBeenCalledWith(
      expect.objectContaining({ gatewayUrl: REMOTE }),
    );
  });

  it("keeps the configured URL when the service omits one", async () => {
    const host = signedInHost();
    mockLoginAndDevice({
      session_token: "sess",
      expires_at: "2026-08-01T00:00:00Z",
      member: { id: "pat" },
    });

    await submitMemberAuth(host);

    expect(host.applySettings).toHaveBeenCalledWith(
      expect.objectContaining({ gatewayUrl: REMOTE }),
    );
  });

  it("adopts a routable URL the service does advertise", async () => {
    const host = signedInHost();
    mockLoginAndDevice({
      session_token: "sess",
      expires_at: "2026-08-01T00:00:00Z",
      member: { id: "pat" },
      gateway: { url: "wss://moved.example.ts.net" },
    });

    await submitMemberAuth(host);

    expect(host.applySettings).toHaveBeenCalledWith(
      expect.objectContaining({ gatewayUrl: "wss://moved.example.ts.net" }),
    );
  });
});

describe("memberPrivilegeLevel wiring", () => {
  it("applyMemberSession persists privilege on signin success", async () => {
    const host = makeHost({ memberEmail: "a@b.co", memberPassword: "pw" });
    mockLoginAndDevice({
      session_token: "sess",
      expires_at: "2026-08-01T00:00:00Z",
      member: { id: "pat", name: "Pat Example", privilege_level: "admin" },
      gateway: { url: "ws://127.0.0.1:18789" },
    });
    await submitMemberAuth(host);
    expect(host.memberPrivilegeLevel).toBe("admin");
    expect(host.memberDisplayName).toBe("Pat Example");
    expect(host.connect).toHaveBeenCalled();
  });

  it("defaults privilege to null when the session omits it", async () => {
    const host = makeHost({ memberEmail: "a@b.co", memberPassword: "pw" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(200, {
        session_token: "sess",
        expires_at: "2026-08-01T00:00:00Z",
        member: { id: "pat" },
        gateway: { url: "ws://127.0.0.1:18789", token: "gw" },
      }),
    );
    await submitMemberAuth(host);
    expect(host.memberPrivilegeLevel).toBeNull();
  });

  it("resumeMemberSession restores privilege from the stored session", async () => {
    saveStoredMemberSession({ sessionToken: "sess", expiresAt: "2026-08-01T00:00:00Z" });
    const host = makeHost();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(200, {
        expires_at: "2026-08-01T00:00:00Z",
        member: { id: "pat", privilege_level: "admin" },
        gateway: { url: "ws://127.0.0.1:18789", token: "gw" },
      }),
    );
    const outcome = await resumeMemberSession(host);
    expect(outcome).toBe("resumed");
    expect(host.memberPrivilegeLevel).toBe("admin");
  });

  it("loadMemberPrivilege populates privilege without touching the gateway", async () => {
    saveStoredMemberSession({ sessionToken: "sess", expiresAt: "2026-08-01T00:00:00Z" });
    const host = makeHost();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(200, {
        expires_at: "2026-08-01T00:00:00Z",
        member: { id: "pat", privilege_level: "admin" },
        gateway: { url: "ws://127.0.0.1:18789", token: "gw" },
      }),
    );
    await loadMemberPrivilege(host);
    expect(host.memberPrivilegeLevel).toBe("admin");
    // Privilege load must not open the gateway connection.
    expect(host.connect).not.toHaveBeenCalled();
  });

  it("loadMemberPrivilege clears privilege when no session is stored", async () => {
    const host = makeHost({ memberPrivilegeLevel: "admin" });
    await loadMemberPrivilege(host);
    expect(host.memberPrivilegeLevel).toBeNull();
  });

  it("signOutMember resets privilege to null", async () => {
    const host = makeHost({ memberPrivilegeLevel: "admin", client: { stop: vi.fn() } });
    await signOutMember(host);
    expect(host.memberPrivilegeLevel).toBeNull();
  });

  it("clears private page data before the logout request finishes", async () => {
    saveStoredMemberSession({ sessionToken: "old-session", expiresAt: "later" });
    const host = makeHost({
      adminBotData: {
        ...createEmptyAdminBotDashboardData(),
        members: [{ id: "old-private" } as never],
        loadedAt: 1,
      },
      adminBotMemberList: {
        ...createEmptyAdminBotMemberList(),
        rows: [{ id: "old-private" } as never],
        loadedAt: 1,
      },
      adminBotRosterLoadedAt: 1,
      adminBotMemberMap: { people: [{ id: "old-private" }] } as never,
      adminBotReimbursement: {
        ...createEmptyAdminBotReimbursementState(),
        messages: [{ role: "user", content: "old receipt" }] as never,
      },
      adminBotLogisticsRequests: [{ id: "old-request" }] as never,
      adminBotLogisticsRequestsLoadedAt: 1,
      adminBotLogisticsOpenRequest: {
        id: "old-request",
        documents: [{ data_base64: "secret" }],
      } as never,
      adminBotLogisticsDescription: "old draft",
      adminBotLogisticsDraftScope: "old-member",
      adminBotNotifications: [{ id: "old-notification" }] as never,
      memberSheet: { rows: [{ id: "old-row" }] } as never,
      memberSheetLoadedAt: 1,
      adminBotProfileOverview: [{ member_id: "old-private" }] as never,
      adminBotProfileOverviewLoadedAt: 1,
      adminBotPaperSlots: { "old-paper": { paperId: "old-paper" } } as never,
      adminBotPaperSlotsLoadedAt: 1,
      labTravel: { matches: [{ people: [{ member_id: "old-peer" }] }] } as never,
      labTravelLookup: { people: [{ member_id: "old-peer" }] } as never,
      labTravelSharing: { enabled: true } as never,
      adminBotTabUsage: { visits: 7 } as never,
      adminBotTabUsageLoadedAt: 1,
    });
    let resolveLogout: (response: Response) => void = () => {};
    vi.spyOn(globalThis, "fetch").mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveLogout = resolve;
      }),
    );

    const pending = signOutMember(host);
    expect(loadStoredMemberSession()).toBeNull();
    expect(host.adminBotData?.members).toEqual([]);
    expect(host.adminBotMemberList?.rows).toEqual([]);
    expect(host.adminBotRosterLoadedAt).toBeNull();
    expect(host.adminBotMemberMap).toBeUndefined();
    expect(host.adminBotReimbursement?.messages).toEqual([]);
    expect(host.adminBotLogisticsRequests).toEqual([]);
    expect(host.adminBotLogisticsRequestsLoadedAt).toBeNull();
    expect(host.adminBotLogisticsOpenRequest).toBeNull();
    expect(host.adminBotLogisticsDescription).toBe("");
    expect(host.adminBotLogisticsDraftScope).toBeNull();
    expect(host.adminBotNotifications).toBeUndefined();
    expect(host.memberSheet).toBeNull();
    expect(host.memberSheetLoadedAt).toBeNull();
    expect(host.adminBotProfileOverview).toEqual([]);
    expect(host.adminBotProfileOverviewLoadedAt).toBeNull();
    expect(host.adminBotPaperSlots).toEqual({});
    expect(host.adminBotPaperSlotsLoadedAt).toBeNull();
    expect(host.labTravel).toBeUndefined();
    expect(host.labTravelLookup).toBeNull();
    expect(host.labTravelSharing).toBeNull();
    expect(host.adminBotTabUsage).toBeNull();
    expect(host.adminBotTabUsageLoadedAt).toBeNull();
    resolveLogout(jsonResponse(200, {}));
    await pending;
  });

  it("a delayed logout of A does not clear a new sign-in for B", async () => {
    saveStoredMemberSession({ sessionToken: "session-a", expiresAt: "later" });
    const oldClient = { stop: vi.fn() };
    const resetViews = vi.fn();
    const host = makeHost({
      memberId: "a",
      client: oldClient,
      resetMemberViewSessionState: resetViews,
      memberEmail: "b@example.com",
      memberPassword: "password-b",
      adminBotLocationDrift: { current_city: "A's city" } as never,
      adminBotLocationDrifts: [{ current_city: "A's city" }] as never,
      adminBotMeetingSeries: [{ key: "a's meeting", topic: "A's meeting", count: 1 }] as never,
      adminBotMeetingSeriesPages: {
        "a's meeting": {
          meetings: [{ id: "A's meeting", recording: { passcode: "private" } }],
          next_cursor: null,
          loading: true,
          error: null,
        },
      } as never,
      adminBotMeetingNudgePreview: { members: [{ id: "a" }] } as never,
      calendarEvents: [{ id: "A's event", summary: "private" }] as never,
      calendarMessages: [{ role: "user", content: "A's private prompt" }],
      calendarSource: { id: "A's calendar", timezone: "UTC", embed_url: "private" },
      adminBotNotice: { kind: "success", text: "A's calendar update" },
      adminBotBroadcastExpiry: "A's date",
      adminBotBroadcastAvailability: "A's private hours",
      adminBotBroadcastTimezone: "America/Toronto",
      adminBotMemberNudge: {
        channel: "email",
        message: "A's private announcement",
        subject: "A only",
        selectedMemberIds: ["a-peer"],
        busy: true,
      },
      adminBotSelectedActionIds: ["a-action"],
      adminBotBulkActionBusy: true,
      adminBotBusyActionId: "a-action",
      adminBotAvailabilityNotesDraft: "A's medical schedule note",
      adminBotTimeAvailabilityDraft: { note: "A's private time" } as never,
      adminBotTimeAwayDraft: { note: "A's holiday" } as never,
      adminBotMilestoneDraft: { label: "A's deadline" } as never,
      adminBotTripDraft: { note: "A's trip" } as never,
      labTravelCityDraft: "A's city",
      myWorkProjectDraft: "A's project",
      myWorkProjectAlias: "a-private",
      myWorkProjectEdits: { a: { title: "A's title", alias: "x", startedOn: "", error: null } },
      myWorkBlockerDraft: { paperId: "a", text: "", title: "A's blocker" },
      myProjects: [{ paper_id: "a", title: "A's project" }] as never,
      myProjectsChoosing: true,
      adminBotVenueFilter: "A's venue",
      adminBotPreregMissingEdit: true,
      profileBadgeNomineeId: "a-peer",
    });
    let finishLogout: ((response: Response) => void) | undefined;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/auth/logout")) {
        return new Promise<Response>((resolve) => {
          finishLogout = resolve;
        });
      }
      if (url.includes("/auth/login")) {
        return jsonResponse(200, {
          session_token: "session-b",
          expires_at: "later",
          member: { id: "b", privilege_level: "member" },
          gateway: { url: "ws://127.0.0.1:18789" },
        });
      }
      if (url.includes("/auth/device-token")) {
        return jsonResponse(200, { token: "device-b", scopes: ["operator.read"] });
      }
      throw new Error(`Unexpected request: ${url}`);
    });

    const pendingLogout = signOutMember(host);
    await vi.waitFor(() => expect(finishLogout).toBeTypeOf("function"));
    expect(oldClient.stop).toHaveBeenCalledOnce();
    host.memberEmail = "b@example.com";
    host.memberPassword = "password-b";
    await submitMemberAuth(host);
    // Once for A's sign-out, and twice for B's sign-in: before and after the token changes.
    expect(resetViews).toHaveBeenCalledTimes(3);
    expect(host.memberId).toBe("b");
    expect(loadStoredMemberSession()?.sessionToken).toBe("session-b");
    expect(host.adminBotLocationDrift).toBeUndefined();
    expect(host.adminBotLocationDrifts).toBeUndefined();
    expect(host.adminBotMeetingSeries).toBeUndefined();
    expect(host.adminBotMeetingSeriesPages).toEqual({});
    expect(host.adminBotMeetingNudgePreview).toBeNull();
    expect(host.calendarEvents).toBeUndefined();
    expect(host.calendarMessages).toEqual([]);
    expect(host.calendarSource).toBeNull();
    expect(host.adminBotNotice).toBeNull();
    expect(host.adminBotBroadcastExpiry).toBeUndefined();
    expect(host.adminBotBroadcastAvailability).toBeUndefined();
    expect(host.adminBotBroadcastTimezone).toBeUndefined();
    expect(host.adminBotMemberNudge).toEqual(createEmptyAdminBotMemberNudgeState());
    expect(host.adminBotSelectedActionIds).toEqual([]);
    expect(host.adminBotBulkActionBusy).toBe(false);
    expect(host.adminBotBusyActionId).toBeNull();
    expect(host.adminBotAvailabilityNotesDraft).toBeNull();
    expect(host.adminBotTimeAvailabilityDraft?.note).toBe("");
    expect(host.adminBotTimeAwayDraft?.note).toBe("");
    expect(host.adminBotMilestoneDraft?.label).toBe("");
    expect(host.adminBotTripDraft?.note).toBe("");
    expect(host.labTravelCityDraft).toBe("");
    expect(host.myWorkProjectDraft).toBeNull();
    expect(host.myWorkProjectAlias).toBe("");
    expect(host.myWorkProjectEdits).toEqual({});
    expect(host.myWorkBlockerDraft).toBeNull();
    expect(host.myProjects).toBeNull();
    expect(host.myProjectsChoosing).toBe(false);
    expect(host.adminBotVenueFilter).toBe("");
    expect(host.adminBotPreregMissingEdit).toBe(false);
    expect(host.profileBadgeNomineeId).toBe("");

    finishLogout?.(jsonResponse(200, {}));
    await pendingLogout;
    expect(host.memberId).toBe("b");
    expect(loadStoredMemberSession()?.sessionToken).toBe("session-b");
    expect(host.client).not.toBe(oldClient);
  });
});

describe("onboarding checklist acknowledgement", () => {
  const onboarding = {
    steps: [
      {
        id: "profile_photo",
        label: "Photo",
        status: "current" as const,
        category: "Getting started",
        required: true,
      },
    ],
  };

  it("submitMemberAuth login leaves the dashboard warning unacknowledged the first time for a member", async () => {
    const host = makeHost({ memberEmail: "a@b.co", memberPassword: "pw" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(200, {
        session_token: "sess",
        expires_at: "2026-08-01T00:00:00Z",
        member: { id: "pat", onboarding },
        gateway: { url: "ws://127.0.0.1:18789", token: "gw" },
      }),
    );
    await submitMemberAuth(host);
    expect(host.adminBotOnboarding).toEqual(onboarding);
    expect(host.adminBotOnboardingAcknowledged).toBe(false);
  });

  it("does not re-warn once the member has acknowledged the checklist, even on a fresh login", async () => {
    const first = makeHost({ memberEmail: "a@b.co", memberPassword: "pw" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(200, {
        session_token: "sess",
        expires_at: "2026-08-01T00:00:00Z",
        member: { id: "pat", onboarding },
        gateway: { url: "ws://127.0.0.1:18789", token: "gw" },
      }),
    );
    await submitMemberAuth(first);
    acknowledgeOnboardingChecklist(first);
    expect(first.adminBotOnboardingAcknowledged).toBe(true);

    const second = makeHost({ memberEmail: "a@b.co", memberPassword: "pw" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(200, {
        session_token: "sess2",
        expires_at: "2026-08-01T00:00:00Z",
        member: { id: "pat", onboarding },
        gateway: { url: "ws://127.0.0.1:18789", token: "gw" },
      }),
    );
    await submitMemberAuth(second);
    expect(second.adminBotOnboardingAcknowledged).toBe(true);
  });

  it("resumeMemberSession keeps warning across reloads until the member acknowledges it", async () => {
    saveStoredMemberSession({ sessionToken: "sess", expiresAt: "2026-08-01T00:00:00Z" });
    const host = makeHost();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(200, {
        expires_at: "2026-08-01T00:00:00Z",
        member: { id: "pat", onboarding },
        gateway: { url: "ws://127.0.0.1:18789", token: "gw" },
      }),
    );
    await resumeMemberSession(host);
    expect(host.adminBotOnboarding).toEqual(onboarding);
    // Unlike the old popup (which stayed hidden on reload once seen once), the dashboard warning
    // reflects real acknowledgement state on every resume, not just the first sign-in.
    expect(host.adminBotOnboardingAcknowledged).toBe(false);
  });

  it("resumeMemberSession does not re-warn once acknowledged in this browser", async () => {
    saveStoredMemberSession({ sessionToken: "sess", expiresAt: "2026-08-01T00:00:00Z" });
    const setup = makeHost({ memberId: "pat" });
    acknowledgeOnboardingChecklist(setup);

    const host = makeHost();
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(200, {
        expires_at: "2026-08-01T00:00:00Z",
        member: { id: "pat", onboarding },
        gateway: { url: "ws://127.0.0.1:18789", token: "gw" },
      }),
    );
    await resumeMemberSession(host);
    expect(host.adminBotOnboardingAcknowledged).toBe(true);
  });

  it("acknowledgeOnboardingChecklist is a no-op without a signed-in member id", () => {
    const host = makeHost({ memberId: null, adminBotOnboardingAcknowledged: false });
    acknowledgeOnboardingChecklist(host);
    // Still flips the in-memory flag (nothing left to warn about locally) even though there is
    // no member id to persist the acknowledgement against.
    expect(host.adminBotOnboardingAcknowledged).toBe(true);
  });

  it("signOutMember clears onboarding state", async () => {
    const host = makeHost({
      adminBotOnboarding: onboarding,
      adminBotOnboardingAcknowledged: false,
      client: { stop: vi.fn() },
    });
    await signOutMember(host);
    expect(host.adminBotOnboarding).toBeNull();
    expect(host.adminBotOnboardingAcknowledged).toBe(true);
  });
});

describe("submitMemberAuth signup", () => {
  it("sends the full Lab Members profile field set, dropping blank/invalid optional fields", async () => {
    const host = makeHost({
      loginMode: "signup",
      memberEmail: "full@example.com",
      memberPassword: "correcthorse",
      memberPasswordConfirm: "correcthorse",
      memberName: "Full Profile",
      memberSlackUserId: "U123",
      memberRole: "PhD student",
      memberAffiliation: "Jinesis Lab",
      memberResearchBranch: "NLP",
      memberResearchTopics: "alignment, rl",
      memberProjects: "proj-a, proj-b",
      memberHoursPerWeek: "20",
      memberLocation: "Toronto",
      memberTimezone: "America/Toronto",
      memberPersonalWebsite: "https://example.com",
      memberNotes: "  ",
    });
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse(200, { status: "pending" }));

    await submitMemberAuth(host);

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const [, init] = fetchSpy.mock.calls[0];
    const body = JSON.parse((init as RequestInit).body as string);
    expect(body.profile).toEqual({
      name: "Full Profile",
      slack_user_id: "U123",
      role: "PhD student",
      affiliation: "Jinesis Lab",
      research_branch: "NLP",
      research_topics: ["alignment", "rl"],
      projects: ["proj-a", "proj-b"],
      hours_per_week: 20,
      location: "Toronto",
      timezone: "America/Toronto",
      personal_website: "https://example.com",
    });
    expect(host.loginPendingNotice).toBe(true);
  });
});

// The browser minting its own device-bound gateway token is what lets a member connect with only
// their login: settings.token stays empty, so the shared gateway secret never reaches the browser.
describe("device-bound gateway token", () => {
  function routedFetch(routes: Record<string, () => Response>) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      const match = Object.keys(routes).find((path) => url.includes(path));
      if (!match) {
        throw new Error(`unexpected fetch: ${url}`);
      }
      return routes[match]!();
    });
  }

  const loginBody = {
    session_token: "sess",
    expires_at: "2026-08-01T00:00:00Z",
    member: { id: "pat", privilege_level: "member" },
    gateway: { url: "ws://127.0.0.1:18789" },
  };

  it("stores the minted token and keeps the shared gateway token out of settings", async () => {
    const host = makeHost({ memberEmail: "a@b.co", memberPassword: "pw" });
    const fetchSpy = routedFetch({
      "/auth/login": () => jsonResponse(200, loginBody),
      "/auth/device-token": () =>
        jsonResponse(200, { token: "device-tok", scopes: ["operator.read"] }),
    });

    await submitMemberAuth(host);

    expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("/auth/device-token"))).toBe(
      true,
    );
    expect(host.applySettings).toHaveBeenCalledWith(expect.objectContaining({ token: "" }));
    expect(host.connect).toHaveBeenCalled();
    const stored = JSON.parse(localStorage.getItem("openclaw.device.auth.v1") ?? "{}");
    expect(Object.values(stored.tokens ?? {})).toContainEqual(
      expect.objectContaining({ token: "device-tok", scopes: ["operator.read"] }),
    );
  });

  it("makes a verified member available while gateway token minting is pending", async () => {
    let finishDevice: ((response: Response) => void) | undefined;
    const deviceResponse = new Promise<Response>((resolve) => {
      finishDevice = resolve;
    });
    const host = makeHost({ memberEmail: "a@b.co", memberPassword: "pw" });
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).includes("/auth/login")) {
        return jsonResponse(200, loginBody);
      }
      if (String(input).includes("/auth/device-token")) {
        return deviceResponse;
      }
      throw new Error(`unexpected fetch: ${String(input)}`);
    });

    const signingIn = submitMemberAuth(host);
    await vi.waitFor(() =>
      expect(fetchSpy.mock.calls.some(([url]) => String(url).includes("/auth/device-token"))).toBe(
        true,
      ),
    );
    expect(host.memberId).toBe("pat");
    expect(loadStoredMemberSession()?.sessionToken).toBe("sess");
    expect(host.connect).not.toHaveBeenCalled();

    finishDevice?.(jsonResponse(200, { token: "device-tok", scopes: ["operator.read"] }));
    await signingIn;
    expect(host.connect).toHaveBeenCalled();
  });

  it("fails closed when the service cannot mint a device token", async () => {
    const host = makeHost({ memberEmail: "a@b.co", memberPassword: "pw" });
    routedFetch({
      "/auth/login": () => jsonResponse(200, loginBody),
      "/auth/device-token": () => jsonResponse(501, { error: { message: "no shared secret" } }),
    });

    await submitMemberAuth(host);

    expect(host.applySettings).not.toHaveBeenCalled();
    expect(host.connect).not.toHaveBeenCalled();
    expect(host.memberFormError).toContain("device credential");
  });

  it("signing out clears the device's gateway token", async () => {
    saveStoredMemberSession({ sessionToken: "sess", expiresAt: "2026-08-01T00:00:00Z" });
    const host = makeHost();
    routedFetch({
      "/auth/session": () =>
        jsonResponse(200, {
          expires_at: "2026-08-01T00:00:00Z",
          member: { id: "pat", privilege_level: "member" },
          gateway: { url: "ws://127.0.0.1:18789" },
        }),
      "/auth/device-token": () =>
        jsonResponse(200, { token: "device-tok", scopes: ["operator.read"] }),
      "/auth/logout": () => jsonResponse(200, {}),
    });

    await resumeMemberSession(host);
    const afterResume = JSON.parse(localStorage.getItem("openclaw.device.auth.v1") ?? "{}");
    expect(JSON.stringify(afterResume)).toContain("device-tok");

    await signOutMember(host);
    const afterSignOut = JSON.parse(localStorage.getItem("openclaw.device.auth.v1") ?? "{}");
    expect(JSON.stringify(afterSignOut)).not.toContain("device-tok");
  });
});

// A connect the gateway refuses for want of an acceptable credential — the device token was
// rejected (rotated shared secret, device no longer paired, revoked token) or none was ever minted
// — must not strand a signed-in member. Recovery re-mints the device credential and fails closed
// when minting is unavailable, so a browser is never handed the shared gateway secret.
describe("recoverFromRejectedDeviceToken", () => {
  it("re-mints the device token rather than handing the member the shared secret", async () => {
    saveStoredMemberSession({ sessionToken: "sess", expiresAt: "2026-08-01T00:00:00Z" });
    const host = makeHost();
    let mintedTokens = 0;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/auth/session")) {
        return jsonResponse(200, {
          expires_at: "2026-08-01T00:00:00Z",
          member: { id: "pat", privilege_level: "member" },
          gateway: { url: "ws://127.0.0.1:18789" },
        });
      }
      if (url.includes("/auth/device-token")) {
        mintedTokens += 1;
        return jsonResponse(200, {
          token: `device-tok-${mintedTokens}`,
          scopes: ["operator.read"],
        });
      }
      throw new Error(`unexpected fetch: ${url}`);
    });

    await resumeMemberSession(host);
    expect(localStorage.getItem("openclaw.device.auth.v1")).toContain("device-tok-1");

    const recovered = await recoverFromRejectedDeviceToken(host);

    expect(recovered).toBe(true);
    // The rejected token is gone and a fresh one took its place, so the reconnect authenticates as
    // the device with settings.token left empty.
    expect(localStorage.getItem("openclaw.device.auth.v1")).toContain("device-tok-2");
    expect(host.applySettings).toHaveBeenLastCalledWith(expect.objectContaining({ token: "" }));
  });

  it("fails closed when the service cannot mint a replacement", async () => {
    saveStoredMemberSession({ sessionToken: "sess", expiresAt: "2026-08-01T00:00:00Z" });
    const host = makeHost();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/auth/device-token")) {
        return jsonResponse(503, { error: { message: "device token issuance is not configured" } });
      }
      return jsonResponse(200, {
        expires_at: "2026-08-01T00:00:00Z",
        member: { id: "pat", privilege_level: "member" },
        gateway: { url: "ws://127.0.0.1:18789" },
      });
    });

    expect(await recoverFromRejectedDeviceToken(host)).toBe(false);
    expect(host.applySettings).not.toHaveBeenCalled();
  });

  it("declines when no member is signed in", async () => {
    const host = makeHost();
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    expect(await recoverFromRejectedDeviceToken(host)).toBe(false);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("declines when neither a mint nor a shared gateway token is available", async () => {
    saveStoredMemberSession({ sessionToken: "sess", expiresAt: "2026-08-01T00:00:00Z" });
    const host = makeHost();
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      if (String(input).includes("/auth/device-token")) {
        return jsonResponse(503, { error: { message: "device token issuance is not configured" } });
      }
      return jsonResponse(200, {
        expires_at: "2026-08-01T00:00:00Z",
        member: { id: "pat", privilege_level: "member" },
      });
    });
    expect(await recoverFromRejectedDeviceToken(host)).toBe(false);
  });
});

describe("toggleOnboardingStep", () => {
  it("saves the step over the member session and refreshes the checklist from the response", async () => {
    saveStoredMemberSession({ sessionToken: "sess-tok", expiresAt: "later" });
    const refreshed = {
      steps: [{ id: "linkedin", status: "complete", label: "Connect on LinkedIn" }],
    };
    const spy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(jsonResponse(200, { id: "pat", onboarding: refreshed }));
    const host = makeHost({ memberId: "pat" });

    await toggleOnboardingStep(host, "linkedin", true);

    expect(spy.mock.calls[0]?.[0]).toBe(`${BASE_URL}/lab/members/pat/onboarding/linkedin`);
    expect(JSON.parse(String(spy.mock.calls[0]?.[1]?.body))).toEqual({ complete: true });
    expect(host.adminBotOnboarding).toEqual(refreshed);
    expect(host.adminBotOnboardingBusyStepId).toBeNull();
    expect(host.adminBotOnboardingError).toBeNull();
  });

  it("does nothing without a stored session", async () => {
    const spy = vi.spyOn(globalThis, "fetch");
    const host = makeHost({ memberId: "pat" });

    await toggleOnboardingStep(host, "linkedin", true);

    expect(spy).not.toHaveBeenCalled();
  });

  it("keeps the old checklist and surfaces an error when the save fails", async () => {
    saveStoredMemberSession({ sessionToken: "sess-tok", expiresAt: "later" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      jsonResponse(403, { error: { message: "insufficient privileges" } }),
    );
    const before = { steps: [], completed: [], remaining: [] };
    const host = makeHost({ memberId: "pat", adminBotOnboarding: before });

    await toggleOnboardingStep(host, "linkedin", true);

    expect(host.adminBotOnboarding).toBe(before);
    expect(host.adminBotOnboardingError).toContain("sign in again");
    expect(host.adminBotOnboardingBusyStepId).toBeNull();
  });
});

describe("device-token recovery latch", () => {
  // A stale device token rejected before sign-in cannot recover: recoverFromRejectedDeviceToken
  // needs a member session and returns false without one. It still sets the once-per-session latch,
  // so the very next connect — the one right after logging in — refused to try again, and the
  // member saw "Auth did not match / device token mismatch" until they reloaded the page.
  it("re-arms recovery when a member signs in", async () => {
    const host = makeHost({ memberEmail: "a@b.co", memberPassword: "pw" });
    host.deviceTokenRecoveryAttempted = true;
    mockLoginAndDevice({
      session_token: "sess",
      expires_at: "2026-08-01T00:00:00Z",
      member: { id: "pat", privilege_level: "member" },
      gateway: { url: "ws://127.0.0.1:18789" },
    });

    await submitMemberAuth(host);

    expect(host.deviceTokenRecoveryAttempted).toBe(false);
    expect(host.tourLoginMember).toBe("pat");
    expect(host.connect).toHaveBeenCalled();
  });
});

describe("viewing the lab as another member", () => {
  const ADMIN_TOKEN = "admin-sess";

  function signedInAdmin() {
    saveStoredMemberSession({ sessionToken: ADMIN_TOKEN, expiresAt: "2026-12-01T00:00:00Z" });
    return makeHost({ memberId: "root", memberPrivilegeLevel: "admin" });
  }

  // The impersonate call, the device token the swap re-mints, and the session read that a resume
  // does -- the three URLs any of these paths can touch.
  function mockService(handlers: {
    impersonate?: () => Response | Promise<Response>;
    session?: () => Response | Promise<Response>;
    stop?: () => Response | Promise<Response>;
  }) {
    return vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes("/auth/impersonate/stop")) {
        return handlers.stop?.() ?? jsonResponse(200, { ended: true });
      }
      if (url.includes("/auth/impersonate")) {
        return (
          handlers.impersonate?.() ??
          jsonResponse(200, {
            session_token: "view-sess",
            expires_at: "2026-09-03T10:30:00Z",
            member: { id: "ada", privilege_level: "member" },
            impersonated_by: { id: "root", name: "Root" },
          })
        );
      }
      if (url.includes("/auth/device-token")) {
        return jsonResponse(200, { token: "device-tok", scopes: ["operator.read"] });
      }
      if (url.includes("/auth/session")) {
        return (
          handlers.session?.() ??
          jsonResponse(200, {
            expires_at: "2026-12-01T00:00:00Z",
            member: { id: "root", privilege_level: "admin" },
          })
        );
      }
      return jsonResponse(200, {});
    });
  }

  it("swaps the active session and parks the admin's own", async () => {
    const host = signedInAdmin();
    mockService({});

    await beginViewAs(host, "ada");

    // The app now reads as the member everywhere, including the privilege that gates admin tabs.
    expect(host.memberId).toBe("ada");
    expect(host.memberPrivilegeLevel).toBe("member");
    expect(host.memberImpersonatedBy).toEqual({ id: "root", name: "Root" });
    // And the way back is on disk, so a reload does not strand the admin in somebody else's view.
    const stored = loadStoredMemberSession();
    expect(stored?.sessionToken).toBe("view-sess");
    expect(stored?.impersonator?.sessionToken).toBe(ADMIN_TOKEN);
  });

  it("cannot restore a late view-as session after sign-out", async () => {
    const host = signedInAdmin();
    let finishStart!: (response: Response) => void;
    const pendingStart = new Promise<Response>((resolve) => {
      finishStart = resolve;
    });
    mockService({ impersonate: () => pendingStart });
    const viewing = beginViewAs(host, "ada");
    await signOutMember(host);
    finishStart(
      jsonResponse(200, {
        session_token: "view-sess",
        expires_at: "later",
        member: { id: "ada" },
        impersonated_by: { id: "root", name: "Root" },
      }),
    );
    await viewing;
    expect(loadStoredMemberSession()).toBeNull();
    expect(host.memberId).toBeNull();
  });

  it("cannot restore the parked admin session after sign-out during stop", async () => {
    const host = signedInAdmin();
    mockService({});
    await beginViewAs(host, "ada");
    let finishStop!: (response: Response) => void;
    const pendingStop = new Promise<Response>((resolve) => {
      finishStop = resolve;
    });
    mockService({ stop: () => pendingStop });
    const stopping = endViewAs(host);
    await signOutMember(host);
    finishStop(jsonResponse(200, { ended: true }));
    await stopping;
    expect(loadStoredMemberSession()).toBeNull();
    expect(host.memberId).toBeNull();
  });

  it("drops cached roster and dashboard data on both sides of view-as", async () => {
    const host = signedInAdmin();
    host.adminBotData = {
      ...createEmptyAdminBotDashboardData(),
      members: [{ id: "admin-private" } as never],
      loadedAt: 1,
    };
    host.adminBotMemberList = {
      ...createEmptyAdminBotMemberList(),
      rows: [{ id: "admin-private" } as never],
      loadedAt: 1,
    };
    mockService({});

    await beginViewAs(host, "ada");
    expect(host.adminBotData?.members).toEqual([]);
    expect(host.adminBotData?.loadedAt).toBeNull();
    expect(host.adminBotMemberList?.rows).toEqual([]);
    expect(host.adminBotMemberList?.loadedAt).toBeNull();

    host.adminBotData = {
      ...createEmptyAdminBotDashboardData(),
      members: [{ id: "member-private" } as never],
      loadedAt: 2,
    };
    host.adminBotMemberList = {
      ...createEmptyAdminBotMemberList(),
      rows: [{ id: "member-private" } as never],
      loadedAt: 2,
    };
    await endViewAs(host);
    expect(host.adminBotData?.members).toEqual([]);
    expect(host.adminBotMemberList?.rows).toEqual([]);
  });

  it("leaves nothing loading from the admin's session once the swap is done", async () => {
    const host = signedInAdmin();
    mockService({});
    // A render between the first clear and the token change starts a dashboard read on the admin's
    // session. It finds the token changed when it lands, so it never resets its own loading flag.
    let cleared = 0;
    host.resetMemberViewSessionState = () => {
      cleared += 1;
      if (cleared === 1) {
        queueMicrotask(() => {
          host.adminBotLoading = true;
          host.adminBotData = {
            ...createEmptyAdminBotDashboardData(),
            members: [{ id: "root" } as never],
          };
        });
      }
    };

    await beginViewAs(host, "ada");

    expect(host.adminBotLoading).toBe(false);
    expect(host.adminBotData?.members).toEqual([]);
  });

  it("keeps the way back across a reload in the middle of a view-as session", async () => {
    const host = signedInAdmin();
    mockService({});
    await beginViewAs(host, "ada");

    // The reload: the stored view-as session is read back and confirmed with the service.
    mockService({
      session: () =>
        jsonResponse(200, {
          expires_at: "2026-09-03T10:30:00Z",
          member: { id: "ada", privilege_level: "member" },
          impersonated_by: { id: "root", name: "Root" },
        }),
    });
    expect(await resumeMemberSession(host)).toBe("resumed");

    expect(host.memberImpersonatedBy).toEqual({ id: "root", name: "Root" });
    expect(loadStoredMemberSession()?.impersonator?.sessionToken).toBe(ADMIN_TOKEN);
  });

  it("puts the admin back where they were, and drops the parked token", async () => {
    const host = signedInAdmin();
    mockService({});
    await beginViewAs(host, "ada");

    await endViewAs(host);

    expect(host.memberId).toBe("root");
    expect(host.memberPrivilegeLevel).toBe("admin");
    expect(host.memberImpersonatedBy).toBeNull();
    const stored = loadStoredMemberSession();
    expect(stored?.sessionToken).toBe(ADMIN_TOKEN);
    expect(stored?.impersonator).toBeUndefined();
  });

  it("refuses to nest, so there is only ever one way back", async () => {
    const host = signedInAdmin();
    const fetchSpy = mockService({});
    await beginViewAs(host, "ada");
    const callsAfterFirst = fetchSpy.mock.calls.length;

    await beginViewAs(host, "grace");

    expect(fetchSpy.mock.calls.length).toBe(callsAfterFirst);
    expect(host.memberId).toBe("ada");
  });

  it("leaves the admin where they are when the service refuses", async () => {
    const host = signedInAdmin();
    mockService({
      impersonate: () => jsonResponse(403, { error: { message: "admin privileges required" } }),
    });

    await beginViewAs(host, "ada");

    expect(host.memberId).toBe("root");
    expect(host.memberImpersonatedBy).toBeUndefined();
    expect(host.memberImpersonationError).toBeTruthy();
    // Nothing was parked, so the stored session is untouched rather than half-swapped.
    expect(loadStoredMemberSession()?.sessionToken).toBe(ADMIN_TOKEN);
  });

  it("signs out rather than stranding the admin when their own session died meanwhile", async () => {
    const host = signedInAdmin();
    let viewing = false;
    mockService({
      impersonate: () => {
        viewing = true;
        return jsonResponse(200, {
          session_token: "view-sess",
          expires_at: "2026-09-03T10:30:00Z",
          member: { id: "ada", privilege_level: "member" },
          impersonated_by: { id: "root", name: "Root" },
        });
      },
      // The admin's own session is gone by the time they come back -- expired, or revoked from
      // another browser. There is nothing to restore, so the gate is the only honest destination.
      session: () =>
        viewing
          ? jsonResponse(401, { error: { message: "authentication required" } })
          : jsonResponse(200, { expires_at: "x", member: { id: "root" } }),
    });
    await beginViewAs(host, "ada");

    await endViewAs(host);

    expect(host.memberId).toBeNull();
    expect(host.memberImpersonatedBy).toBeNull();
    expect(loadStoredMemberSession()).toBeNull();
  });
});

describe("refresh preserves sessions during temporary failures", () => {
  it.each([200, 401])(
    "ignores a stale %s response even when the stored token is unchanged",
    async (status) => {
      saveStoredMemberSession({ sessionToken: "same-session", expiresAt: "later" });
      let resolveSession!: (response: Response) => void;
      vi.spyOn(globalThis, "fetch").mockReturnValue(
        new Promise<Response>((resolve) => {
          resolveSession = resolve;
        }),
      );
      const host = makeHost({ memberId: "current-member", memberPrivilegeLevel: "admin" });
      let current = true;
      const pending = resumeMemberSession(host, () => current);

      current = false;
      resolveSession(jsonResponse(status, { member: { id: "stale-member" } }));

      expect(await pending).toBe("no-session");
      expect(loadStoredMemberSession()?.sessionToken).toBe("same-session");
      expect(host.memberId).toBe("current-member");
      expect(host.connect).not.toHaveBeenCalled();
    },
  );

  it("does not connect or store a device token after the instance becomes stale", async () => {
    saveStoredMemberSession({ sessionToken: "same-session", expiresAt: "later" });
    let resolveDevice!: (response: Response) => void;
    let deviceRequested = false;
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const path = String(input);
      if (path.includes("/auth/session")) {
        return Promise.resolve(
          jsonResponse(200, {
            expires_at: "later",
            member: { id: "current-member", privilege_level: "member" },
          }),
        );
      }
      if (path.includes("/auth/device-token")) {
        deviceRequested = true;
        return new Promise<Response>((resolve) => {
          resolveDevice = resolve;
        });
      }
      throw new Error(`Unexpected request: ${path}`);
    });
    const host = makeHost();
    let current = true;
    const pending = resumeMemberSession(host, () => current);
    await vi.waitFor(() => expect(deviceRequested).toBe(true));

    current = false;
    resolveDevice(jsonResponse(200, { token: "stale-device-token", scopes: ["operator.read"] }));

    expect(await pending).toBe("resumed");
    expect(host.connect).not.toHaveBeenCalled();
    expect(localStorage.getItem("openclaw.device.auth.v1") ?? "").not.toContain(
      "stale-device-token",
    );
  });

  it("does not restore a session that was signed out while resume was loading", async () => {
    saveStoredMemberSession({ sessionToken: "old-session", expiresAt: "later" });
    let resolveSession: (response: Response) => void = () => {};
    vi.spyOn(globalThis, "fetch").mockReturnValue(
      new Promise<Response>((resolve) => {
        resolveSession = resolve;
      }),
    );
    const host = makeHost();
    const pending = resumeMemberSession(host);
    clearStoredMemberSession();
    resolveSession(jsonResponse(200, { member: { id: "old-private" } }));
    expect(await pending).toBe("no-session");
    expect(host.memberId).toBeNull();
  });

  it.each([404, 429, 500, 502, 503])("keeps a stored login after HTTP %s", async (status) => {
    saveStoredMemberSession({
      sessionToken: "synthetic-session",
      expiresAt: "2030-01-01T00:00:00Z",
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse(status, {}));
    expect(await resumeMemberSession(makeHost())).toBe("unreachable");
    expect(loadStoredMemberSession()?.sessionToken).toBe("synthetic-session");
  });
  it.each([401, 403])("clears rejected sessions after HTTP %s", async (status) => {
    saveStoredMemberSession({
      sessionToken: "synthetic-session",
      expiresAt: "2030-01-01T00:00:00Z",
    });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse(status, {}));
    expect(await resumeMemberSession(makeHost())).toBe("cleared");
    expect(loadStoredMemberSession()).toBeNull();
  });

  it("drops private state and the gateway connection when a stored session is rejected", async () => {
    saveStoredMemberSession({ sessionToken: "rejected-session", expiresAt: "later" });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(jsonResponse(401, {}));
    const stop = vi.fn();
    const host = makeHost({
      memberId: "former-member",
      memberPrivilegeLevel: "admin",
      connected: true,
      client: { stop },
      adminBotData: {
        ...createEmptyAdminBotDashboardData(),
        members: [{ id: "private-member" } as never],
        loadedAt: 1,
      },
      adminBotMemberList: {
        ...createEmptyAdminBotMemberList(),
        rows: [{ id: "private-member" } as never],
        loadedAt: 1,
      },
      resetMemberViewSessionState: vi.fn(),
    });

    expect(await resumeMemberSession(host)).toBe("cleared");
    expect(loadStoredMemberSession()).toBeNull();
    expect(host.memberId).toBeNull();
    expect(host.memberPrivilegeLevel).toBeNull();
    expect(host.adminBotData?.members).toEqual([]);
    expect(host.adminBotMemberList?.rows).toEqual([]);
    expect(host.resetMemberViewSessionState).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(host.connected).toBe(false);
    expect(host.client).toBeNull();
    expect(host.applySettings).toHaveBeenCalledWith(expect.objectContaining({ token: "" }));
  });
});
