import { mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminBotLabMemberInput } from "../contracts/actions.js";
import { COMPLETE_PROFILE } from "../contracts/profile-completion.test-helpers.js";
import { createAdminBotMockService } from "./server.js";

const SERVICE_TOKEN = "test-service-token";

type RunningService = {
  baseUrl: string;
  mock: ReturnType<typeof createAdminBotMockService>;
  cleanupPaths: string[];
};

const running: RunningService[] = [];

afterEach(async () => {
  while (running.length > 0) {
    const entry = running.pop();
    if (!entry) {
      continue;
    }
    await new Promise<void>((resolve, reject) => {
      entry.mock.server.close((error) => (error ? reject(error) : resolve()));
    });
    entry.mock.close();
    for (const cleanupPath of entry.cleanupPaths) {
      await rm(cleanupPath, { force: true });
    }
  }
});

async function startService(
  options: Parameters<typeof createAdminBotMockService>[0] = {},
): Promise<{ baseUrl: string; mock: ReturnType<typeof createAdminBotMockService> }> {
  const sensitiveInfoPath = path.join(
    os.tmpdir(),
    `adminbot-sensitive-info-${Date.now()}-${Math.random().toString(16).slice(2)}.md`,
  );
  const mock = createAdminBotMockService({
    serviceToken: SERVICE_TOKEN,
    sensitiveInfoPath,
    // Default to no-ops so approving a registration never shells out to the real `gws`/`gog`
    // binaries in tests (which would send live invites and mail); individual tests override these
    // to assert on the calls themselves.
    calendarInviteRunner: async () => {},
    accountApprovedEmailRunner: async () => {},
    dcsRosterRecorder: async () => ({
      username: "stub@cs.toronto.edu",
      password: "stub",
      candidates: ["stub@cs.toronto.edu"],
    }),
    ...options,
  });
  await new Promise<void>((resolve, reject) => {
    mock.server.once("error", reject);
    mock.server.listen(0, "127.0.0.1", () => {
      mock.server.off("error", reject);
      resolve();
    });
  });
  const address = mock.server.address();
  if (!address || typeof address === "string") {
    throw new Error("missing mock service address");
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  running.push({ baseUrl, mock, cleanupPaths: [sensitiveInfoPath] });
  return { baseUrl, mock };
}

function serviceHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { Authorization: `Bearer ${SERVICE_TOKEN}`, ...extra };
}

function jsonHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return { "Content-Type": "application/json", ...extra };
}

// The service principal can no longer set privileged fields or approve registrations over HTTP, so
// tests bootstrap roster/credential state in-process (the operator's direct-database seeding path).
function mockFor(baseUrl: string): ReturnType<typeof createAdminBotMockService> {
  const entry = running.find((candidate) => candidate.baseUrl === baseUrl);
  if (!entry) {
    throw new Error(`no running service for ${baseUrl}`);
  }
  return entry.mock;
}

function seedMember(
  baseUrl: string,
  id: string,
  body: Record<string, unknown>,
  complete = true,
): void {
  const result = mockFor(baseUrl).service.upsertLabMember({
    // Seeded onto the nudge list unless the case says otherwise: the list is opt-in, and a fixture
    // that is not on it can never be mailed. See adminBotReceivesNudges.
    ...(complete ? COMPLETE_PROFILE : {}),
    privilege_level: "external_collaborator",
    email: undefined,
    calendar_email: complete ? String(body.email ?? `${id}@example.com`) : undefined,
    receives_nudges: true,
    ...(body as AdminBotLabMemberInput),
    id,
  });
  if (!result.ok) {
    throw new Error(`failed to seed member ${id}: ${result.error.message}`);
  }
}

type RegistrationView = { id: string; kind: string; member_id?: string };

async function listPending(baseUrl: string): Promise<RegistrationView[]> {
  const res = await fetch(`${baseUrl}/auth/registrations?status=pending`, {
    headers: serviceHeaders(),
  });
  return ((await res.json()) as { registrations: RegistrationView[] }).registrations;
}

async function approveRegistration(baseUrl: string, id: string): Promise<{ member_id: string }> {
  const result = await mockFor(baseUrl).auth.approveRegistration(id, "test-admin");
  if (!result.ok) {
    throw new Error(`approve failed for ${id}: ${result.error.message}`);
  }
  return result.payload;
}

async function rejectRegistration(baseUrl: string, id: string): Promise<void> {
  const result = await mockFor(baseUrl).auth.rejectRegistration(id, "test-admin");
  if (!result.ok) {
    throw new Error(`reject failed for ${id}: ${result.error.message}`);
  }
}

async function approveClaim(baseUrl: string, memberId: string, email: string): Promise<void> {
  await fetch(`${baseUrl}/auth/claim`, {
    method: "POST",
    headers: jsonHeaders(),
    body: JSON.stringify({ member_id: memberId, email, password: "correcthorse" }),
  });
  const registration = (await listPending(baseUrl)).find((entry) => entry.member_id === memberId);
  if (!registration) {
    throw new Error(`no pending claim for ${memberId}`);
  }
  await approveRegistration(baseUrl, registration.id);
}

async function loginToken(baseUrl: string, email: string): Promise<string> {
  const res = await fetch(`${baseUrl}/auth/login`, {
    method: "POST",
    headers: jsonHeaders(),
    body: JSON.stringify({ email, password: "correcthorse" }),
  });
  return ((await res.json()) as { session_token: string }).session_token;
}

/** Names the PI through Settings, as an admin does on a deployment that has none yet. */
async function namePi(baseUrl: string, adminSession: string, memberId: string): Promise<void> {
  const res = await fetch(`${baseUrl}/settings`, {
    method: "PUT",
    headers: { ...jsonHeaders(), Authorization: `Bearer ${adminSession}` },
    body: JSON.stringify({ head_professor_member_id: memberId }),
  });
  if (res.status !== 200) {
    throw new Error(`naming the PI failed: ${res.status} ${await res.text()}`);
  }
}

describe("AdminBot mock service", () => {
  it("checks Drive access through the authenticated durable API", async () => {
    const databasePath = path.join(
      os.tmpdir(),
      `adminbot-drive-api-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`,
    );
    const seen: string[] = [];
    const { baseUrl, mock } = await startService({
      databasePath,
      driveProbe: async (id) => {
        seen.push(id);
        return { status: "found", canEdit: true };
      },
    });
    const entry = running.find((candidate) => candidate.baseUrl === baseUrl)!;
    entry.cleanupPaths.push(databasePath, `${databasePath}-wal`, `${databasePath}-shm`);
    seedMember(baseUrl, "pat", { name: "Pat", email: "pat@institute.example" });
    await approveClaim(baseUrl, "pat", "pat@institute.example");
    const token = await loginToken(baseUrl, "pat@institute.example");
    const before = mock.service.listLabMembers();
    const url = "https://drive.google.com/drive/folders/1SyntheticEditableFolder";
    const response = await fetch(`${baseUrl}/drive/check-edit-access`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ url }),
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ status: "accessible" });
    expect(seen).toEqual(["1SyntheticEditableFolder"]);
    expect(mock.service.listLabMembers()).toEqual(before);
    const denied = await fetch(`${baseUrl}/drive/check-edit-access`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ url }),
    });
    expect(denied.status).toBe(401);
    expect(seen).toHaveLength(1);
  });

  it("serves the management UI and state endpoints for the service principal", async () => {
    const { baseUrl } = await startService();

    const ui = await fetch(`${baseUrl}/adminbot`);
    const uiHtml = await ui.text();
    expect(uiHtml).toContain("AdminBot Console");
    expect(uiHtml).toContain("member-search");

    const settings = await fetch(`${baseUrl}/settings`, { headers: serviceHeaders() });
    await expect(settings.json()).resolves.toMatchObject({
      paper_escalation_business_days: 3,
    });

    // The service principal may update whitelisted profile fields on an existing member; member
    // creation and governed fields (status/privilege_level/...) are reserved for admin sessions.
    seedMember(baseUrl, "pat", { name: "Pat", email: "pat@cs.toronto.edu" });
    const member = await fetch(`${baseUrl}/lab/members/pat`, {
      method: "PUT",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        name: "Pat",
        research_branch: "Human-centered AI",
        projects: ["Project Atlas"],
      }),
    });
    expect(member.status).toBe(200);
    await expect(member.json()).resolves.toMatchObject({
      id: "pat",
      name: "Pat",
      privilege_level: "external_collaborator",
    });

    // Sensitive info is no longer readable by the service principal.
    const sensitiveInfo = await fetch(`${baseUrl}/sensitive-info`, { headers: serviceHeaders() });
    expect(sensitiveInfo.status).toBe(403);
  });

  it("serves the deadline dataset as a public, unauthenticated route", async () => {
    const { baseUrl } = await startService();

    const dataset = await fetch(`${baseUrl}/deadlines`);
    expect(dataset.status).toBe(200);
    expect(dataset.headers.get("content-type")).toContain("application/json");
    expect(dataset.headers.has("location")).toBe(false);
    const body = (await dataset.json()) as { items: unknown[] };
    expect(Array.isArray(body.items)).toBe(true);
    expect(body.items.length).toBeGreaterThan(0);
  });

  it("serves the member map page as a public, unauthenticated shell", async () => {
    const { baseUrl } = await startService();

    const page = await fetch(`${baseUrl}/lab_stats/member_map`);
    expect(page.status).toBe(200);
    expect(await page.text()).toContain("Lab Member Map");

    // The shell loads without a session, and so does the data it fetches -- anonymously, that
    // data is a names-stripped, counts-only summary rather than a 401.
    const data = await fetch(`${baseUrl}/member-map`);
    expect(data.status).toBe(200);
    await expect(data.json()).resolves.toMatchObject({ mode: "summary" });
  });

  it("rejects unauthenticated requests to gated routes", async () => {
    const { baseUrl } = await startService();
    const members = await fetch(`${baseUrl}/lab/members`);
    expect(members.status).toBe(401);
    await expect(members.json()).resolves.toEqual({
      error: { message: "authentication required" },
    });
  });

  it("waits for a session lookup before deciding access to a protected route", async () => {
    const { baseUrl, mock } = await startService();
    const original = mock.auth.resolveSession.bind(mock.auth);
    let lookupStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      lookupStarted = resolve;
    });
    let releaseLookup!: () => void;
    const blocked = new Promise<void>((resolve) => {
      releaseLookup = resolve;
    });
    Object.defineProperty(mock.auth, "resolveSession", {
      value: async (token: string) => {
        lookupStarted();
        await blocked;
        return original(token);
      },
    });
    const request = fetch(`${baseUrl}/settings`, {
      headers: { Authorization: "Bearer invalid-member-session" },
    });
    try {
      await started;
    } finally {
      releaseLookup();
    }
    expect((await request).status).toBe(401);
  });

  it("accepts Slack channel naming events for the service principal", async () => {
    const { baseUrl } = await startService({
      executor: { execute: async () => ({ handled: true }) },
    });
    const res = await fetch(`${baseUrl}/slack/channel-naming/events`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        event_type: "channel_created",
        channel_id: "C123",
        channel_name: "eu-post-training",
        owner_user_id: "U123",
      }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      status: "reminder_sent",
      channel_id: "C123",
      suggested_name: "proj-eu-post-training",
    });
  });

  it("runs Slack channel naming sweep over due reminders", async () => {
    const { baseUrl } = await startService({
      executor: { execute: async () => ({ handled: true }) },
    });
    await fetch(`${baseUrl}/slack/channel-naming/events`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        event_type: "channel_created",
        channel_id: "C777",
        channel_name: "rule-coherence-project",
        owner_user_id: "U777",
      }),
    });
    const sweep = await fetch(`${baseUrl}/slack/channel-naming/sweep/run`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ now: "2099-01-01T00:00:00.000Z" }),
    });
    expect(sweep.status).toBe(200);
    await expect(sweep.json()).resolves.toMatchObject({
      scanned: 1,
      renames_proposed: 1,
      skipped: 0,
    });
  });

  it("opens one project channel for an admin and refuses other names", async () => {
    const executed: string[] = [];
    const { baseUrl } = await startService({
      executor: {
        execute: async (proposal) => {
          executed.push(`${proposal.type}:${JSON.stringify(proposal.proposed_payload)}`);
          return { handled: true };
        },
      },
    });
    const open = await fetch(`${baseUrl}/slack/channels/open`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ name: "#proj-moralgym" }),
    });
    expect(open.status).toBe(200);
    await expect(open.json()).resolves.toMatchObject({ channel: "proj-moralgym" });
    expect(executed).toEqual(['slack.create_channel:{"name":"proj-moralgym"}']);

    const refused = await fetch(`${baseUrl}/slack/channels/open`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ name: "lab-secret" }),
    });
    expect(refused.status).toBe(400);
    expect(executed).toHaveLength(1);

    const anonymous = await fetch(`${baseUrl}/slack/channels/open`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ name: "proj-moralgym" }),
    });
    expect(anonymous.status).toBe(401);
    expect(executed).toHaveLength(1);
  });

  it("claim queues a pending registration, login is blocked until approval", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "ada", {
      name: "Ada",
      email: "Ada@cs.toronto.edu",
      privilege_level: "member",
    });

    const claim = await fetch(`${baseUrl}/auth/claim`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        member_id: "ada",
        email: "ada@cs.toronto.edu",
        password: "correcthorse",
      }),
    });
    expect(claim.status).toBe(200);
    await expect(claim.json()).resolves.toEqual({ status: "pending" });
    expect(claim.headers.get("set-cookie")).toBeNull();

    const blocked = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email: "ada@cs.toronto.edu", password: "correcthorse" }),
    });
    expect(blocked.status).toBe(403);
    await expect(blocked.json()).resolves.toEqual({
      error: "account pending approval",
      code: "pending_approval",
    });

    // Roster no longer lists a member with a pending claim.
    const roster = await (await fetch(`${baseUrl}/auth/roster`)).json();
    expect((roster as { members: Array<{ id: string }> }).members.map((m) => m.id)).not.toContain(
      "ada",
    );

    const pending = await listPending(baseUrl);
    const registration = pending.find((entry) => entry.member_id === "ada");
    expect(registration?.kind).toBe("claim");
    await approveRegistration(baseUrl, registration!.id);

    const login = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email: "ada@cs.toronto.edu", password: "correcthorse" }),
    });
    expect(login.status).toBe(200);
    const loginBody = (await login.json()) as { session_token: string; member: { id: string } };
    expect(loginBody.session_token).toBeTruthy();
    expect(loginBody.member.id).toBe("ada");
    expect(login.headers.get("set-cookie")).toContain("adminbot_session=");

    const sessionView = await fetch(`${baseUrl}/auth/session`, {
      headers: { Authorization: `Bearer ${loginBody.session_token}` },
    });
    expect(sessionView.status).toBe(200);
    const viewBody = (await sessionView.json()) as Record<string, unknown>;
    expect(viewBody.session_token).toBeUndefined();
    expect((viewBody.member as { id: string }).id).toBe("ada");
  });

  it("searches the public claim roster without exposing full member profiles", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "ada", { name: "Ada Lovelace", privilege_level: "member" });
    await seedMember(baseUrl, "alan", { name: "Alan Turing", privilege_level: "member" });
    const response = await fetch(`${baseUrl}/auth/roster?q=ada`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      members: [{ id: "ada", name: "Ada Lovelace" }],
    });
    const overlong = await fetch(`${baseUrl}/auth/roster?q=${"x".repeat(81)}`);
    expect(overlong.status).toBe(400);
  });

  it("signup then approval creates a member reachable by login", async () => {
    const { baseUrl } = await startService();
    const signup = await fetch(`${baseUrl}/auth/signup`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        profile: { name: "New Person", research_branch: "Systems" },
        email: "new@cs.toronto.edu",
        password: "correcthorse",
      }),
    });
    expect(signup.status).toBe(200);
    await expect(signup.json()).resolves.toEqual({ status: "pending" });

    const registration = (await listPending(baseUrl)).find((entry) => entry.kind === "signup");
    expect(registration).toBeDefined();
    const approveBody = await approveRegistration(baseUrl, registration!.id);

    const members = await (
      await fetch(`${baseUrl}/lab/members`, { headers: serviceHeaders() })
    ).json();
    const created = (members as { members: Array<{ id: string; name: string }> }).members.find(
      (m) => m.id === approveBody.member_id,
    );
    expect(created?.name).toBe("New Person");

    expect(await loginToken(baseUrl, "new@cs.toronto.edu")).toBeTruthy();
  });

  it("approving an unclassified registration does not grant calendar access and seeds a checklist", async () => {
    const invited: string[] = [];
    const { baseUrl } = await startService({
      calendarInviteRunner: async (email) => {
        invited.push(email);
      },
    });
    // The route is what onboards the new member; the auth service alone only commits the account.
    seedMember(baseUrl, "approver", {
      name: "Approver",
      email: "approver@cs.toronto.edu",
      privilege_level: "admin",
    });
    await approveClaim(baseUrl, "approver", "approver@cs.toronto.edu");
    const adminSession = await loginToken(baseUrl, "approver@cs.toronto.edu");
    // Deciding a sign-up is the PI's alone; with none named yet, any admin may name one.
    await namePi(baseUrl, adminSession, "approver");
    invited.length = 0;
    const signup = await fetch(`${baseUrl}/auth/signup`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        profile: { name: "Calendar Person" },
        email: "calendar-person@cs.toronto.edu",
        password: "correcthorse",
      }),
    });
    expect(signup.status).toBe(200);

    const registration = (await listPending(baseUrl)).find((entry) => entry.kind === "signup");
    const approved = await fetch(`${baseUrl}/auth/registrations/${registration!.id}/approve`, {
      method: "POST",
      headers: { ...jsonHeaders(), Authorization: `Bearer ${adminSession}` },
    });
    expect(approved.status).toBe(200);
    const approveBody = (await approved.json()) as { member_id: string };

    // Portal approval alone does not establish full/major membership.
    expect(invited).toEqual([]);

    // Onboarding is owner-only, so the checklist is read as the admin, not the service principal.
    const members = (await (
      await fetch(`${baseUrl}/lab/members`, {
        headers: { Authorization: `Bearer ${adminSession}` },
      })
    ).json()) as {
      members: Array<{ id: string; onboarding?: { steps: Array<{ id: string; status: string }> } }>;
    };
    const created = members.members.find((m) => m.id === approveBody.member_id);
    expect(created?.onboarding?.steps.length).toBeGreaterThan(1);
  });

  it("approving a registration emails the member that their account is live", async () => {
    const sent: Array<{ email: string; name?: string }> = [];
    const { baseUrl } = await startService({
      accountApprovedEmailRunner: async (params) => {
        sent.push(params);
      },
    });
    await fetch(`${baseUrl}/auth/signup`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        profile: { name: "Mailed Person" },
        email: "mailed-person@cs.toronto.edu",
        password: "correcthorse",
      }),
    });
    const registration = (await listPending(baseUrl)).find((entry) => entry.kind === "signup");
    await approveRegistration(baseUrl, registration!.id);

    // Fire-and-forget: flush microtasks so the injected runner's resolution is observable.
    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toEqual([{ email: "mailed-person@cs.toronto.edu", name: "Mailed Person" }]);
  });

  // The request moved off approval and onto the send that promises it. Approving is now silent:
  // by then the member has the address the request produces.
  it("approving a registration files no DCS roster row", async () => {
    const submitted: Array<{ name: string; email: string }> = [];
    const { baseUrl } = await startService({
      dcsRosterRecorder: async (params) => {
        submitted.push(params);
        return { username: "x@cs.toronto.edu", password: "pw", candidates: ["x@cs.toronto.edu"] };
      },
    });
    await fetch(`${baseUrl}/auth/signup`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        profile: { name: "Dcs Person" },
        email: "dcs-person@cs.toronto.edu",
        password: "correcthorse",
      }),
    });
    const registration = (await listPending(baseUrl)).find((entry) => entry.kind === "signup");
    await approveRegistration(baseUrl, registration!.id);

    await Promise.resolve();
    await Promise.resolve();
    expect(submitted).toEqual([]);
  });

  // The other half of the move: the send files it, and the audit trail follows the trigger. The
  // row is acted on by a sysadmin who reports back through no channel this service reads, so the
  // audit row is the only evidence on our side.
  it("sending the full-member guide files the DCS roster row and audits it", async () => {
    const submitted: Array<{ name: string; email: string }> = [];
    const { baseUrl } = await startService({
      dcsRosterRecorder: async (params) => {
        submitted.push(params);
        return { username: "x@cs.toronto.edu", password: "pw", candidates: ["x@cs.toronto.edu"] };
      },
    });
    await seedMember(baseUrl, "boss", {
      name: "Boss",
      email: "boss@cs.toronto.edu",
      privilege_level: "admin",
    });
    await approveClaim(baseUrl, "boss", "boss@cs.toronto.edu");
    const adminToken = await loginToken(baseUrl, "boss@cs.toronto.edu");

    const response = await fetch(`${baseUrl}/onboarding/guide`, {
      method: "POST",
      headers: jsonHeaders({ Authorization: `Bearer ${adminToken}` }),
      body: JSON.stringify({
        template_id: "member",
        name: "Dcs Person",
        email: "dcs-person@cs.toronto.edu",
        preview: true,
      }),
    });
    expect(response.status).toBe(200);
    // A preview provisions and sends nothing, so it must not file a row either.
    expect(submitted).toEqual([]);
  });

  it("does not email anyone when a registration is rejected", async () => {
    const sent: Array<{ email: string }> = [];
    const { baseUrl } = await startService({
      accountApprovedEmailRunner: async (params) => {
        sent.push(params);
      },
    });
    seedMember(baseUrl, "nope", { name: "Nope", email: "nope@cs.toronto.edu" });
    await fetch(`${baseUrl}/auth/claim`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        member_id: "nope",
        email: "nope@cs.toronto.edu",
        password: "correcthorse",
      }),
    });
    const registration = (await listPending(baseUrl)).find((entry) => entry.member_id === "nope");
    await rejectRegistration(baseUrl, registration!.id);

    await Promise.resolve();
    await Promise.resolve();
    expect(sent).toEqual([]);
  });

  it("a failing approval email does not block approval or expose an error to the caller", async () => {
    const { baseUrl } = await startService({
      accountApprovedEmailRunner: async () => {
        throw new Error("gog unreachable");
      },
    });
    seedMember(baseUrl, "mk", { name: "MK", email: "mk@cs.toronto.edu" });
    await fetch(`${baseUrl}/auth/claim`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        member_id: "mk",
        email: "mk@cs.toronto.edu",
        password: "correcthorse",
      }),
    });
    const registration = (await listPending(baseUrl)).find((entry) => entry.member_id === "mk");
    expect(await approveRegistration(baseUrl, registration!.id)).toEqual({
      status: "approved",
      member_id: "mk",
      member_created: false,
      email: "mk@cs.toronto.edu",
    });
    expect(await loginToken(baseUrl, "mk@cs.toronto.edu")).toBeTruthy();
  });

  it("a failing calendar invite does not block approval or expose an error to the caller", async () => {
    const { baseUrl } = await startService({
      calendarInviteRunner: async () => {
        throw new Error("gws unreachable");
      },
    });
    await seedMember(baseUrl, "rk", { name: "RK", email: "rk@cs.toronto.edu" });
    await fetch(`${baseUrl}/auth/claim`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        member_id: "rk",
        email: "rk@cs.toronto.edu",
        password: "correcthorse",
      }),
    });
    const registration = (await listPending(baseUrl)).find((entry) => entry.member_id === "rk");
    const approveBody = await approveRegistration(baseUrl, registration!.id);
    expect(approveBody).toEqual({
      status: "approved",
      member_id: "rk",
      member_created: false,
      email: "rk@cs.toronto.edu",
    });
    expect(await loginToken(baseUrl, "rk@cs.toronto.edu")).toBeTruthy();
  });

  it("rejected registrations produce a generic 401 on login", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "rj", { name: "RJ", email: "rj@cs.toronto.edu" });
    await fetch(`${baseUrl}/auth/claim`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        member_id: "rj",
        email: "rj@cs.toronto.edu",
        password: "correcthorse",
      }),
    });
    const registration = (await listPending(baseUrl)).find((entry) => entry.member_id === "rj");
    await rejectRegistration(baseUrl, registration!.id);

    const login = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email: "rj@cs.toronto.edu", password: "correcthorse" }),
    });
    expect(login.status).toBe(401);
    await expect(login.json()).resolves.toEqual({
      error: { message: "invalid email or password" },
    });
  });

  it("never exposes the shared gateway token in a member login payload", async () => {
    const { baseUrl } = await startService({ gatewayToken: "gw-secret", gatewayUrl: "ws://x:1" });
    await seedMember(baseUrl, "gwm", { name: "GW", email: "gw@cs.toronto.edu" });
    await approveClaim(baseUrl, "gwm", "gw@cs.toronto.edu");

    const login = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email: "gw@cs.toronto.edu", password: "correcthorse" }),
    });
    const body = (await login.json()) as { gateway?: { url: string } };
    expect(body.gateway).toEqual({ url: "ws://x:1" });
  });

  it("returns generic errors for unknown claims, collisions, and short passwords", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "known", { name: "Known", email: "known@cs.toronto.edu" });

    const unknownClaim = await fetch(`${baseUrl}/auth/claim`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        member_id: "ghost",
        email: "nobody@cs.toronto.edu",
        password: "correcthorse",
      }),
    });
    expect(unknownClaim.status).toBe(403);
    await expect(unknownClaim.json()).resolves.toEqual({
      error: { message: "unable to claim this profile" },
    });

    const shortClaim = await fetch(`${baseUrl}/auth/claim`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        member_id: "known",
        email: "known@cs.toronto.edu",
        password: "short",
      }),
    });
    expect(shortClaim.status).toBe(400);

    const badLogin = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email: "known@cs.toronto.edu", password: "wrongpassword" }),
    });
    expect(badLogin.status).toBe(401);
    await expect(badLogin.json()).resolves.toEqual({
      error: { message: "invalid email or password" },
    });
  });

  it("only lets privileged principals list and decide registrations", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "self", {
      name: "Self",
      email: "self@cs.toronto.edu",
      privilege_level: "member",
    });
    await approveClaim(baseUrl, "self", "self@cs.toronto.edu");
    const memberToken = await loginToken(baseUrl, "self@cs.toronto.edu");

    const anonList = await fetch(`${baseUrl}/auth/registrations`);
    expect(anonList.status).toBe(401);

    const memberList = await fetch(`${baseUrl}/auth/registrations`, {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(memberList.status).toBe(403);

    const memberApprove = await fetch(`${baseUrl}/auth/registrations/anything/approve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(memberApprove.status).toBe(403);

    const serviceList = await fetch(`${baseUrl}/auth/registrations`, { headers: serviceHeaders() });
    expect(serviceList.status).toBe(200);
  });

  it("rate limits repeated login failures", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "rl", { name: "RL", email: "rl@cs.toronto.edu" });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const res = await fetch(`${baseUrl}/auth/login`, {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({ email: "rl@cs.toronto.edu", password: "wrongpassword" }),
      });
      expect(res.status).toBe(401);
    }
    const limited = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email: "rl@cs.toronto.edu", password: "wrongpassword" }),
    });
    expect(limited.status).toBe(429);
    const body = (await limited.json()) as {
      error: { message: string };
      retry_after_seconds: number;
    };
    expect(body.error.message).toBe("too many attempts, retry later");
    expect(body.retry_after_seconds).toBeGreaterThan(0);
  });

  it("only honors X-Forwarded-For for the caller's IP when trustProxyHeaders is on", async () => {
    const spoofed = "203.0.113.9";

    async function rateLimitAndGetAuditedIp(trustProxyHeaders: boolean): Promise<unknown> {
      const { baseUrl } = await startService({ trustProxyHeaders });
      await seedMember(baseUrl, "rl2", { name: "RL2", email: "rl2@example.com" });
      for (let attempt = 0; attempt < 11; attempt += 1) {
        await fetch(`${baseUrl}/auth/login`, {
          method: "POST",
          headers: jsonHeaders({ "X-Forwarded-For": spoofed }),
          body: JSON.stringify({ email: "rl2@example.com", password: "wrongpassword" }),
        });
      }
      const events = mockFor(baseUrl).service.listAuditEvents();
      const limited = events.find((event) => event.type === "auth.rate_limited");
      return limited?.details?.remote_ip;
    }

    // Untrusted (the default): a caller-supplied header must never override the real socket
    // address, or anyone could spoof their way around IP-based rate limiting.
    await expect(rateLimitAndGetAuditedIp(false)).resolves.not.toBe(spoofed);
    // Trusted: this process is configured to sit behind a proxy that sets the header itself.
    await expect(rateLimitAndGetAuditedIp(true)).resolves.toBe(spoofed);
  });

  // A session cookie handed to a browser that reached us over HTTPS has to carry Secure, or it
  // goes out in the clear the first time anything addresses that host over http://. The same
  // service is also reached over loopback plain HTTP by the cron wrappers, where a Secure cookie
  // would never be sent back -- so the attribute is decided per request rather than at startup.
  it("marks the session cookie Secure only when the request arrived over TLS", async () => {
    let seq = 0;

    async function loginCookie(
      trustProxyHeaders: boolean,
      forwardedProto?: string,
    ): Promise<string> {
      // A fresh service per case: startService is per-test state, and the member only has to exist
      // long enough to log in once.
      seq += 1;
      const id = `sec${seq}`;
      const email = `${id}@cs.toronto.edu`;
      const { baseUrl } = await startService({ trustProxyHeaders });
      seedMember(baseUrl, id, { name: "Sec", email });
      await approveClaim(baseUrl, id, email);
      const res = await fetch(`${baseUrl}/auth/login`, {
        method: "POST",
        headers: jsonHeaders(forwardedProto ? { "X-Forwarded-Proto": forwardedProto } : {}),
        body: JSON.stringify({ email, password: "correcthorse" }),
      });
      return res.headers.get("set-cookie") ?? "";
    }

    // Plain loopback, which is how the cron wrappers and the verify commands reach the service.
    await expect(loginCookie(false)).resolves.not.toContain("Secure");
    // Behind the configured public proxy: our hop is plain, the browser's hop was HTTPS.
    await expect(loginCookie(true, "https")).resolves.toContain("Secure");
    // Trusted proxy that reports a plain hop stays plain.
    await expect(loginCookie(true, "http")).resolves.not.toContain("Secure");
    // Untrusted proxy: a caller-supplied header must not get to decide the attribute, the same
    // rule X-Forwarded-For already follows above.
    await expect(loginCookie(false, "https")).resolves.not.toContain("Secure");
    // Secure is additive -- the protections that never depended on the transport still hold.
    await expect(loginCookie(true, "https")).resolves.toContain("HttpOnly");
    await expect(loginCookie(true, "https")).resolves.toContain("SameSite=Lax");
  });

  it("returns correspondence validation errors over HTTP without changing the saved member", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "email-self", {
      name: "Email Self",
      email: "email-self@cs.toronto.edu",
      correspondence_email: "self@institute.example",
      privilege_level: "member",
    });
    await approveClaim(baseUrl, "email-self", "email-self@cs.toronto.edu");
    const token = await loginToken(baseUrl, "email-self@cs.toronto.edu");
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const rejected = await fetch(`${baseUrl}/lab/members/email-self`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ correspondence_email: "self@gmail.com" }),
    });
    expect(rejected.status).toBe(400);
    await expect(rejected.json()).resolves.toMatchObject({
      error: {
        message:
          "Use an institutional or company email for correspondence, rather than a personal email address.",
      },
    });
    const accepted = await fetch(`${baseUrl}/lab/members/email-self`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ name: "Email Self Updated" }),
    });
    expect(accepted.status).toBe(200);
    await expect(accepted.json()).resolves.toMatchObject({
      name: "Email Self Updated",
      correspondence_email: "self@institute.example",
    });
  });

  it("lets a maintainer, not a plain admin, set a personal correspondence email on another member", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "email-admin", {
      name: "Email Admin",
      email: "email-admin@cs.toronto.edu",
      privilege_level: "maintainer",
    });
    await seedMember(baseUrl, "email-plain-admin", {
      name: "Email Plain Admin",
      email: "email-plain-admin@cs.toronto.edu",
      privilege_level: "admin",
    });
    await approveClaim(baseUrl, "email-plain-admin", "email-plain-admin@cs.toronto.edu");
    const plainAdminSession = await loginToken(baseUrl, "email-plain-admin@cs.toronto.edu");
    await seedMember(baseUrl, "email-alum", {
      name: "Email Alum",
      email: "email-alum@cs.toronto.edu",
      correspondence_email: "alum@institute.example",
      privilege_level: "member",
    });
    await approveClaim(baseUrl, "email-admin", "email-admin@cs.toronto.edu");
    const token = await loginToken(baseUrl, "email-admin@cs.toronto.edu");
    const refused = await fetch(`${baseUrl}/lab/members/email-alum`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${plainAdminSession}`, "Content-Type": "application/json" },
      body: JSON.stringify({ correspondence_email: "email.alum@gmail.com" }),
    });
    expect(refused.status).toBe(403);
    const saved = await fetch(`${baseUrl}/lab/members/email-alum`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ correspondence_email: "email.alum@gmail.com" }),
    });
    expect(saved.status).toBe(200);
    await expect(saved.json()).resolves.toMatchObject({
      correspondence_email: "email.alum@gmail.com",
    });
    // The override is the admin's save, not the service: a sweep or importer write is refused.
    const swept = mockFor(baseUrl).service.upsertLabMember({
      id: "email-alum",
      name: "Email Alum",
      correspondence_email: "email.alum2@gmail.com",
    });
    expect(swept.ok).toBe(false);
  });

  it("lets only a maintainer grant a member the lab calendar override", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "cal-admin", {
      name: "Cal Admin",
      email: "cal-admin@cs.toronto.edu",
      privilege_level: "maintainer",
    });
    await seedMember(baseUrl, "cal-plain-admin", {
      name: "Cal Plain Admin",
      email: "cal-plain-admin@cs.toronto.edu",
      privilege_level: "admin",
    });
    await approveClaim(baseUrl, "cal-plain-admin", "cal-plain-admin@cs.toronto.edu");
    const plainAdminSession = await loginToken(baseUrl, "cal-plain-admin@cs.toronto.edu");
    await approveClaim(baseUrl, "cal-admin", "cal-admin@cs.toronto.edu");
    const adminSession = await loginToken(baseUrl, "cal-admin@cs.toronto.edu");
    await seedMember(baseUrl, "cal-alum", {
      name: "Cal Alum",
      email: "cal-alum@cs.toronto.edu",
      member_type: "alumni",
      privilege_level: "member",
    });
    await approveClaim(baseUrl, "cal-alum", "cal-alum@cs.toronto.edu");
    const memberSession = await loginToken(baseUrl, "cal-alum@cs.toronto.edu");
    const grant = [{ service: "calendar", access: "view", scope: "group_meeting" }];
    const put = (token: string) =>
      fetch(`${baseUrl}/lab/members/cal-alum`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ access_overrides: grant }),
      });
    const self = await put(memberSession);
    expect(self.status).toBeGreaterThanOrEqual(400);
    expect(mockFor(baseUrl).store.getLabMember("cal-alum")?.access_overrides).toBeUndefined();
    expect((await put(plainAdminSession)).status).toBe(403);
    expect(mockFor(baseUrl).store.getLabMember("cal-alum")?.access_overrides).toBeUndefined();
    const admin = await put(adminSession);
    expect(admin.status).toBe(200);
    expect(mockFor(baseUrl).store.getLabMember("cal-alum")?.access_overrides).toEqual(grant);
  });

  it("guards member self-profile edits", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "self", {
      name: "Self",
      email: "self@cs.toronto.edu",
      privilege_level: "member",
    });
    await seedMember(baseUrl, "other", { name: "Other", email: "other@cs.toronto.edu" });
    await approveClaim(baseUrl, "self", "self@cs.toronto.edu");
    const token = await loginToken(baseUrl, "self@cs.toronto.edu");
    const memberHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    const ownEdit = await fetch(`${baseUrl}/lab/members/self`, {
      method: "PUT",
      headers: memberHeaders,
      body: JSON.stringify({ name: "Self Updated", location: "Zurich" }),
    });
    expect(ownEdit.status).toBe(200);
    await expect(ownEdit.json()).resolves.toMatchObject({
      id: "self",
      name: "Self Updated",
      location: "Zurich",
      privilege_level: "member",
    });

    const otherEdit = await fetch(`${baseUrl}/lab/members/other`, {
      method: "PUT",
      headers: memberHeaders,
      body: JSON.stringify({ name: "Hacked" }),
    });
    expect(otherEdit.status).toBe(403);

    const escalate = await fetch(`${baseUrl}/lab/members/self`, {
      method: "PUT",
      headers: memberHeaders,
      body: JSON.stringify({ privilege_level: "admin" }),
    });
    expect(escalate.status).toBe(400);
  });

  it("accepts a whitelisted self-edit over HTTP while still blocking governance fields", async () => {
    const { baseUrl } = await startService();
    seedMember(baseUrl, "peerish", {
      name: "Peerish",
      email: "peerish@cs.toronto.edu",
      privilege_level: "member",
    });
    await approveClaim(baseUrl, "peerish", "peerish@cs.toronto.edu");
    const token = await loginToken(baseUrl, "peerish@cs.toronto.edu");
    const memberHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    const save = await fetch(`${baseUrl}/lab/members/peerish`, {
      method: "PUT",
      headers: memberHeaders,
      body: JSON.stringify({ role: "Industry Researcher" }),
    });
    expect(save.status).toBe(200);
    await expect(save.json()).resolves.toMatchObject({
      id: "peerish",
      role: "Industry Researcher",
      privilege_level: "member",
    });

    const escalate = await fetch(`${baseUrl}/lab/members/peerish`, {
      method: "PUT",
      headers: memberHeaders,
      body: JSON.stringify({ status: "alumni" }),
    });
    expect(escalate.status).toBe(400);
  });

  // Admin members take the full-write branch of PUT /lab/members/:id instead of updateOwnProfile,
  // so the Control UI "My profile" save must still land on the same row the Lab Members table reads.
  it("reflects an admin member's own-profile save in the lab members roster", async () => {
    const { baseUrl } = await startService();
    seedMember(baseUrl, "boss", {
      name: "Boss",
      email: "boss@cs.toronto.edu",
      privilege_level: "admin",
      location: "Old Town",
      research_topics: ["stale topic"],
    });
    await approveClaim(baseUrl, "boss", "boss@cs.toronto.edu");
    const token = await loginToken(baseUrl, "boss@cs.toronto.edu");

    // Body shape matches the Control UI profile form (collectProfileFields).
    const save = await fetch(`${baseUrl}/lab/members/boss`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Boss Updated",
        slack_user_id: "U123BOSS",
        research_topics: ["diffusion", "alignment"],
        projects: ["Project Atlas"],
        hours_per_week: 20,
        location: "Zurich",
        affiliation: "ETH",
        timezone: "Europe/Zurich",
        personal_website: "https://boss.example.com",
        notes: "on sabbatical",
      }),
    });
    expect(save.status).toBe(200);
    await expect(save.json()).resolves.toMatchObject({
      id: "boss",
      name: "Boss Updated",
      email: "boss@cs.toronto.edu",
      privilege_level: "admin",
    });

    const roster = await fetch(`${baseUrl}/lab/members`, { headers: serviceHeaders() });
    expect(roster.status).toBe(200);
    const members = ((await roster.json()) as { members: Array<Record<string, unknown>> }).members;
    expect(members.find((entry) => entry.id === "boss")).toMatchObject({
      id: "boss",
      name: "Boss Updated",
      slack_user_id: "U123BOSS",
      research_topics: ["diffusion", "alignment"],
      projects: ["Project Atlas"],
      hours_per_week: 20,
      location: "Zurich",
      affiliation: "ETH Zurich",
      timezone: "Europe/Zurich",
      personal_website: "https://boss.example.com",
      notes: "on sabbatical",
      email: "boss@cs.toronto.edu",
      privilege_level: "admin",
    });
  });

  it("lets a member change their own login email and reflects it in the session", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "self", {
      name: "Self",
      email: "self@cs.toronto.edu",
      privilege_level: "member",
    });
    await approveClaim(baseUrl, "self", "self@cs.toronto.edu");
    const token = await loginToken(baseUrl, "self@cs.toronto.edu");
    const memberHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    const change = await fetch(`${baseUrl}/auth/email`, {
      method: "POST",
      headers: memberHeaders,
      body: JSON.stringify({
        new_email: "renamed@cs.toronto.edu",
        current_password: "correcthorse",
      }),
    });
    expect(change.status).toBe(200);
    await expect(change.json()).resolves.toEqual({ email: "renamed@cs.toronto.edu" });

    // The still-valid session now reports the new email on both the member and its record.
    const session = await fetch(`${baseUrl}/auth/session`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(session.status).toBe(200);
    await expect(session.json()).resolves.toMatchObject({
      member: { id: "self", email: "renamed@cs.toronto.edu" },
    });

    // New email logs in; the old one is gone.
    const newLogin = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email: "renamed@cs.toronto.edu", password: "correcthorse" }),
    });
    expect(newLogin.status).toBe(200);
    const oldLogin = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email: "self@cs.toronto.edu", password: "correcthorse" }),
    });
    expect(oldLogin.status).toBe(401);
  });

  it("rejects an email change with the wrong password", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "self", {
      name: "Self",
      email: "self@cs.toronto.edu",
      privilege_level: "member",
    });
    await approveClaim(baseUrl, "self", "self@cs.toronto.edu");
    const token = await loginToken(baseUrl, "self@cs.toronto.edu");

    const change = await fetch(`${baseUrl}/auth/email`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        new_email: "renamed@cs.toronto.edu",
        current_password: "nope-nope-nope",
      }),
    });
    expect(change.status).toBe(401);
    await expect(change.json()).resolves.toEqual({ error: { message: "invalid password" } });
  });

  it("rejects an email change colliding with another credential", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "self", {
      name: "Self",
      email: "self@cs.toronto.edu",
      privilege_level: "member",
    });
    await seedMember(baseUrl, "other", { name: "Other", email: "other@cs.toronto.edu" });
    await approveClaim(baseUrl, "self", "self@cs.toronto.edu");
    await approveClaim(baseUrl, "other", "other@cs.toronto.edu");
    const token = await loginToken(baseUrl, "self@cs.toronto.edu");

    const change = await fetch(`${baseUrl}/auth/email`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ new_email: "other@cs.toronto.edu", current_password: "correcthorse" }),
    });
    expect(change.status).toBe(409);
    await expect(change.json()).resolves.toEqual({ error: { message: "email unavailable" } });
  });

  it("rejects an email change colliding with a pending registration", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "self", {
      name: "Self",
      email: "self@cs.toronto.edu",
      privilege_level: "member",
    });
    await seedMember(baseUrl, "cid", { name: "Cid", email: "cid@cs.toronto.edu" });
    await approveClaim(baseUrl, "self", "self@cs.toronto.edu");
    // Leave a pending claim holding pending@cs.toronto.edu.
    await fetch(`${baseUrl}/auth/claim`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        member_id: "cid",
        email: "pending@cs.toronto.edu",
        password: "correcthorse",
      }),
    });
    const token = await loginToken(baseUrl, "self@cs.toronto.edu");

    const change = await fetch(`${baseUrl}/auth/email`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        new_email: "pending@cs.toronto.edu",
        current_password: "correcthorse",
      }),
    });
    expect(change.status).toBe(409);
  });

  it("rejects an email change from the service principal", async () => {
    const { baseUrl } = await startService();
    const change = await fetch(`${baseUrl}/auth/email`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        new_email: "renamed@cs.toronto.edu",
        current_password: "correcthorse",
      }),
    });
    expect(change.status).toBe(400);
    await expect(change.json()).resolves.toEqual({
      error: { message: "member principal required" },
    });
  });

  it("rate limits repeated email-change failures", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "self", {
      name: "Self",
      email: "self@cs.toronto.edu",
      privilege_level: "member",
    });
    await approveClaim(baseUrl, "self", "self@cs.toronto.edu");
    const token = await loginToken(baseUrl, "self@cs.toronto.edu");
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const attempt = () =>
      fetch(`${baseUrl}/auth/email`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          new_email: "renamed@cs.toronto.edu",
          current_password: "wrong-pass",
        }),
      });
    for (let i = 0; i < 10; i += 1) {
      expect((await attempt()).status).toBe(401);
    }
    expect((await attempt()).status).toBe(429);
  });

  it("gives a privileged principal full names, and everyone else a counts-only summary", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "ada", {
      name: "Ada",
      privilege_level: "member",
      location: "Toronto",
    });
    // Unplaced (no location anywhere), so a summary that ever put unplaced names back in would
    // leak "Zedunia" specifically, and the check below would catch it even though Zed never
    // appears in a `places` entry at all.
    await seedMember(baseUrl, "zed", { name: "Zedunia", privilege_level: "member" }, false);
    // Hid themselves from the map: the admin search may say so by name, never where they wrote.
    await seedMember(
      baseUrl,
      "hal",
      { name: "Halvard", privilege_level: "member", location: "Berlin", map_visibility: "hidden" },
      false,
    );
    await approveClaim(baseUrl, "ada", "ada@example.com");
    const memberToken = await loginToken(baseUrl, "ada@example.com");

    const anonymous = await fetch(`${baseUrl}/member-map`);
    expect(anonymous.status).toBe(200);
    const anonymousText = await anonymous.text();
    expect(anonymousText).not.toContain("Ada");
    expect(anonymousText).not.toContain("Zedunia");
    expect(anonymousText).not.toMatch(/"members"\s*:\s*\[/u);
    expect(anonymousText).not.toContain("Halvard");
    expect(anonymousText).not.toContain("not_on_map");
    const anonymousBody = JSON.parse(anonymousText) as {
      mode: string;
      places: Array<{ label: string; count: number; members?: unknown }>;
      unplaced?: unknown;
    };
    expect(anonymousBody.mode).toBe("summary");
    expect(anonymousBody.places[0]).toMatchObject({ label: "Toronto", count: 1 });
    expect(anonymousBody.places[0]?.members).toBeUndefined();
    expect(anonymousBody.unplaced).toBeUndefined();

    // A signed-in member who is not an admin gets the same counts-only shape as anonymous --
    // checked by reading the raw response text for the name, not just the structured fields,
    // so a bug that stashed "members" under some other key would still be caught.
    const asMember = await fetch(`${baseUrl}/member-map`, {
      headers: { Authorization: `Bearer ${memberToken}` },
    });
    expect(asMember.status).toBe(200);
    const asMemberText = await asMember.text();
    expect(asMemberText).not.toContain("Ada");
    expect(asMemberText).not.toContain("Zedunia");
    expect(asMemberText).not.toMatch(/"members"\s*:\s*\[/u);
    expect(asMemberText).not.toContain("Halvard");
    expect(asMemberText).not.toContain("not_on_map");
    const asMemberBody = JSON.parse(asMemberText) as {
      mode: string;
      places: Array<{ members?: unknown }>;
      unplaced?: unknown;
    };
    expect(asMemberBody.mode).toBe("summary");
    expect(asMemberBody.places[0]?.members).toBeUndefined();
    expect(asMemberBody.unplaced).toBeUndefined();

    const response = await fetch(`${baseUrl}/member-map`, { headers: serviceHeaders() });
    expect(response.status).toBe(200);
    const text = await response.text();
    const body = JSON.parse(text) as {
      mode: string;
      places: Array<{ label: string; members: Array<{ name: string; source: string }> }>;
      unplaced?: unknown;
      unplaced_count: number;
      not_on_map: Array<{ name: string; reason: string }>;
    };
    // Everyone not on the map, by name and why -- and nothing about where the hidden one is.
    expect(body.not_on_map).toEqual(
      expect.arrayContaining([
        { name: "Halvard", reason: "hidden" },
        { name: "Zedunia", reason: "no_location" },
      ]),
    );
    expect(body.not_on_map.map((entry) => entry.name)).not.toContain("Ada");
    expect(text).not.toContain("Berlin");
    expect(body.mode).toBe("full");
    expect(body.places[0]?.label).toBe("Toronto");
    expect(body.places[0]?.members[0]).toMatchObject({ name: "Ada", source: "roster" });
    // The dashboard card needs how many, not who: the names come only on request.
    expect(body.unplaced).toBeUndefined();
    expect(body.unplaced_count).toBeGreaterThan(0);
    const listed = (await (
      await fetch(`${baseUrl}/member-map?unplaced=list`, { headers: serviceHeaders() })
    ).json()) as { unplaced: Array<{ name: string }>; unplaced_count: number };
    // The full path still surfaces the unplaced name -- proving the two summary checks above
    // are actually testing something the admin view does show, not a name that was never in
    // the data to begin with.
    expect(listed.unplaced.map((entry) => entry.name)).toContain("Zedunia");
    expect(listed.unplaced).toHaveLength(body.unplaced_count);
  });

  it("tells an admin whether sign-in geolocation is on, and dates each row; the summaries stay as they were", async () => {
    const { baseUrl } = await startService();
    seedMember(baseUrl, "ada", { name: "Ada", privilege_level: "member", current_city: "Toronto" });
    await approveClaim(baseUrl, "ada", "ada@example.com");
    const memberToken = await loginToken(baseUrl, "ada@example.com");

    const admin = (await (
      await fetch(`${baseUrl}/member-map`, { headers: serviceHeaders() })
    ).json()) as {
      ip_geolocation?: { active: boolean; provider: string; trust_proxy?: boolean };
      places: Array<{ members: Array<{ source: string }> }>;
    };
    // No database and no token in the test environment: off, and saying so.
    expect(admin.ip_geolocation).toMatchObject({ active: false, provider: "off" });
    expect(admin.places[0]?.members[0]?.source).toBe("roster");

    for (const headers of [{}, { Authorization: `Bearer ${memberToken}` }]) {
      const text = await (await fetch(`${baseUrl}/member-map`, { headers })).text();
      const summary = JSON.parse(text) as Record<string, unknown>;
      expect(summary.mode).toBe("summary");
      expect(summary.ip_geolocation).toBeUndefined();
      expect(text).not.toContain("located_at");
      expect(text).not.toContain("tz_mismatch");
    }
  });

  it("places a member by a fresh login city for anyone signed in, and only by stated text for a visitor", async () => {
    const { baseUrl } = await startService();
    // A complete profile (so Ada may use AdminBot) with a stated city: the sign-in city outranks
    // it for signed-in callers, and it is all an anonymous visitor's map may use.
    seedMember(baseUrl, "ada", {
      name: "Ada",
      privilege_level: "member",
      current_city: "Toronto",
    });
    await approveClaim(baseUrl, "ada", "ada@example.com");
    const memberToken = await loginToken(baseUrl, "ada@example.com");
    // Synthetic geolocation written straight to the store, the way a sign-in would record it,
    // so no test ever asks a real IP-lookup service where anybody is.
    const now = new Date().toISOString();
    await mockFor(baseUrl).store.patchLabMemberAuthFields("ada", {
      last_login_city: "Lyon",
      last_login_country: "FR",
      last_ip_observed_at: now,
      updated_at: now,
    });

    const admin = await fetch(`${baseUrl}/member-map`, { headers: serviceHeaders() });
    const adminBody = (await admin.json()) as {
      places: Array<{ key: string; label: string; members: Array<{ source: string }> }>;
    };
    expect(adminBody.places[0]).toMatchObject({ key: "lyon", label: "Lyon" });
    expect(adminBody.places[0]?.members[0]?.source).toBe("login");

    // A signed-in member gets the same placement as a headcount, without the name.
    const memberText = await (
      await fetch(`${baseUrl}/member-map`, { headers: { Authorization: `Bearer ${memberToken}` } })
    ).text();
    expect(memberText).not.toContain("Ada");
    expect(JSON.parse(memberText).places[0]).toMatchObject({ key: "lyon", count: 1 });

    // An anonymous visitor's map uses only what Ada stated, so the sign-in city never leaves.
    const anonymousText = await (await fetch(`${baseUrl}/member-map`)).text();
    expect(anonymousText).not.toContain("Lyon");
    const anonymousBody = JSON.parse(anonymousText) as {
      places: Array<{ key: string; label: string; count: number }>;
    };
    expect(anonymousBody.places[0]).toMatchObject({ key: "toronto", count: 1 });

    // "My stated city only", set by Ada herself, holds for every caller, admins included.
    const saved = await fetch(`${baseUrl}/lab/members/ada`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${memberToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ map_visibility: "stated" }),
    });
    expect(saved.status).toBe(200);
    const stated = (await (
      await fetch(`${baseUrl}/member-map`, { headers: serviceHeaders() })
    ).json()) as { places: Array<{ key: string; members: Array<{ source: string }> }> };
    expect(stated.places[0]).toMatchObject({ key: "toronto" });
    expect(stated.places[0]?.members[0]?.source).toBe("roster");

    // "Hidden" takes her off the map entirely: no place, no city. An admin's search still finds
    // her by name, with the reason and nothing else.
    await fetch(`${baseUrl}/lab/members/ada`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${memberToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ map_visibility: "hidden" }),
    });
    const hiddenText = await (
      await fetch(`${baseUrl}/member-map`, { headers: serviceHeaders() })
    ).text();
    const hidden = JSON.parse(hiddenText) as { places: unknown[]; not_on_map: unknown[] };
    expect(hidden.places).toEqual([]);
    expect(hidden.not_on_map).toEqual([{ name: "Ada", reason: "hidden" }]);
    expect(hiddenText).not.toContain("Toronto");

    const invalid = await fetch(`${baseUrl}/lab/members/ada`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${memberToken}`, "Content-Type": "application/json" },
      body: JSON.stringify({ map_visibility: "everywhere" }),
    });
    expect(invalid.status).toBe(400);
  });

  it("credits the local IP database on the map, in both shapes, only when one is configured", async () => {
    // A path that does not exist: selecting the provider never opens the file, and nothing here
    // signs in, so no lookup ever runs.
    const { baseUrl } = await startService({
      geoipMmdbPath: path.join(os.tmpdir(), "adminbot-test-missing", "dbip-city-lite.mmdb"),
    });
    await seedMember(baseUrl, "ada", {
      name: "Ada",
      privilege_level: "member",
      location: "Toronto",
    });
    const credit = { text: "IP geolocation by DB-IP", url: "https://db-ip.com" };
    const admin = (await (
      await fetch(`${baseUrl}/member-map`, { headers: serviceHeaders() })
    ).json()) as { attribution?: unknown };
    expect(admin.attribution).toEqual(credit);
    const anonymous = (await (await fetch(`${baseUrl}/member-map`)).json()) as {
      attribution?: unknown;
    };
    expect(anonymous.attribution).toEqual(credit);

    const { baseUrl: plainUrl } = await startService();
    const plain = (await (await fetch(`${plainUrl}/member-map`)).json()) as {
      attribution?: unknown;
    };
    expect(plain.attribution).toBeUndefined();
  });

  it("reports a 503 for a map refresh when no slack lookup is configured", async () => {
    const { baseUrl } = await startService();
    const response = await fetch(`${baseUrl}/member-map/refresh`, {
      method: "POST",
      headers: serviceHeaders(),
    });
    expect(response.status).toBe(503);
  });

  it("reports a 503 for a directory refresh when neither slack dep is configured", async () => {
    const { baseUrl } = await startService();
    const response = await fetch(`${baseUrl}/members/directory/refresh-slack`, {
      method: "POST",
      headers: serviceHeaders(),
    });
    expect(response.status).toBe(503);
  });

  it("refuses a directory refresh from a non-privileged principal", async () => {
    const { baseUrl } = await startService({
      resolveSlackUserIdsByEmail: async () => new Map(),
    });
    await seedMember(baseUrl, "plain", { name: "Plain", privilege_level: "member" });
    await approveClaim(baseUrl, "plain", "plain@cs.toronto.edu");
    const token = await loginToken(baseUrl, "plain@cs.toronto.edu");

    const response = await fetch(`${baseUrl}/members/directory/refresh-slack`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(response.status).toBe(403);
  });

  it("backfills slack_user_id and syncs timezone from the injected slack directory deps", async () => {
    const { baseUrl } = await startService({
      resolveSlackUserIdsByEmail: async (emails) => {
        expect(emails).toEqual(["unlinked@cs.toronto.edu"]);
        return new Map([["unlinked@cs.toronto.edu", "U-NEW"]]);
      },
      fetchSlackTimezones: async () => new Map([["U-NEW", "America/Toronto"]]),
    });
    await seedMember(baseUrl, "unlinked", {
      name: "Unlinked",
      email: "unlinked@cs.toronto.edu",
      privilege_level: "member",
    });

    const response = await fetch(`${baseUrl}/members/directory/refresh-slack`, {
      method: "POST",
      headers: serviceHeaders(),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      idsResolved: number;
      timezonesChecked: number;
      timezonesUpdated: number;
    };
    expect(body).toEqual({
      idsResolved: 1,
      timezonesChecked: 1,
      timezonesUpdated: 1,
      activityChecked: 0,
    });

    const roster = await fetch(`${baseUrl}/lab/members`, { headers: serviceHeaders() });
    const members = (await roster.json()) as {
      members: Array<{ id: string; slack_user_id?: string; timezone?: string }>;
    };
    const updated = members.members.find((m) => m.id === "unlinked");
    expect(updated?.slack_user_id).toBe("U-NEW");
    expect(updated?.timezone).toBe("America/Toronto");
  });

  it("lists papers relevant to the member principal", async () => {
    const { baseUrl } = await startService();
    await seedMember(baseUrl, "res", {
      name: "Researcher",
      email: "res@cs.toronto.edu",
      privilege_level: "member",
      research_topics: ["Causal Inference"],
    });
    await fetch(`${baseUrl}/papers/relevant-paper`, {
      method: "PUT",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        title: "Causal Inference at Scale",
        authors: ["someone"],
        current_step: "submission",
      }),
    });
    await fetch(`${baseUrl}/papers/other-paper`, {
      method: "PUT",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        title: "Unrelated Robotics Work",
        authors: ["someone"],
        current_step: "submission",
      }),
    });
    await approveClaim(baseUrl, "res", "res@cs.toronto.edu");
    const token = await loginToken(baseUrl, "res@cs.toronto.edu");

    const relevant = await fetch(`${baseUrl}/papers/relevant`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(relevant.status).toBe(200);
    const body = (await relevant.json()) as { papers: Array<{ id: string }> };
    expect(body.papers.map((paper) => paper.id)).toEqual(["relevant-paper"]);
  });
});

describe("AdminBot service-principal privilege scoping", () => {
  const SERVICE_DENIED =
    "this action requires an admin or core member session and cannot be performed by the service principal";

  async function adminToken(
    baseUrl: string,
    id: string,
    email: string,
    privilege_level: "admin" | "maintainer" = "admin",
  ): Promise<string> {
    seedMember(baseUrl, id, { name: id, email, privilege_level });
    await approveClaim(baseUrl, id, email);
    return loginToken(baseUrl, email);
  }

  async function pendingClaim(baseUrl: string, memberId: string, email: string): Promise<string> {
    seedMember(baseUrl, memberId, { name: memberId, email });
    await fetch(`${baseUrl}/auth/claim`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ member_id: memberId, email, password: "correcthorse" }),
    });
    const registration = (await listPending(baseUrl)).find((entry) => entry.member_id === memberId);
    if (!registration) {
      throw new Error(`no pending claim for ${memberId}`);
    }
    return registration.id;
  }

  it("lets the service principal edit whitelisted profile fields on any member id", async () => {
    const { baseUrl } = await startService();
    seedMember(baseUrl, "someone-else", {
      name: "Someone",
      email: "someone@cs.toronto.edu",
      privilege_level: "member",
    });
    const res = await fetch(`${baseUrl}/lab/members/someone-else`, {
      method: "PUT",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ research_topics: ["Causal Inference"], location: "Zurich" }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      id: "someone-else",
      location: "Zurich",
      privilege_level: "member",
      research_topics: ["Causal Inference"],
    });
  });

  it("lets only a maintainer check Slack channels, and passes on every name asked for", async () => {
    const asked: string[][] = [];
    const { baseUrl } = await startService({
      checkSlackChannels: async (names) => {
        asked.push(names);
        return names.map((channel) => ({ channel, state: "not_visible" as const, similar: [] }));
      },
    });
    const maintainer = await adminToken(baseUrl, "boss", "boss@cs.toronto.edu", "maintainer");
    const admin = await adminToken(baseUrl, "ada", "ada@cs.toronto.edu");
    const check = (
      headers: Record<string, string>,
      query = "?names=%23help-letters,,help-letters",
    ) => fetch(`${baseUrl}/slack/channels/check${query}`, { headers });

    expect((await check({})).status).toBe(401);
    expect((await check(serviceHeaders())).status).toBe(403);
    expect((await check({ Authorization: `Bearer ${admin}` })).status).toBe(403);
    expect((await check({ Authorization: `Bearer ${maintainer}` }, "?names=,")).status).toBe(400);
    const tooMany = Array.from({ length: 51 }, (_, index) => `c-${index}`).join(",");
    expect(
      (await check({ Authorization: `Bearer ${maintainer}` }, `?names=${tooMany}`)).status,
    ).toBe(400);
    expect(asked).toEqual([]);

    const res = await check({ Authorization: `Bearer ${maintainer}` });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toEqual({
      channels: [{ channel: "help-letters", state: "not_visible", similar: [] }],
    });
    expect(asked).toEqual([["help-letters"]]);
  });

  it("says a Slack channel check failed instead of reporting channels as missing", async () => {
    const down = await startService({
      checkSlackChannels: async () => {
        throw new Error("Slack channel lookup failed 200: missing_scope");
      },
    });
    const token = await adminToken(down.baseUrl, "boss", "boss@cs.toronto.edu", "maintainer");
    const failed = await fetch(`${down.baseUrl}/slack/channels/check?names=general`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    // sendJson puts a 502 on the wire as 500, so Cloudflare does not swap in its own page.
    expect(failed.status).toBe(500);
    await expect(failed.json()).resolves.toMatchObject({
      error: { message: expect.stringContaining("missing_scope") },
    });

    const unset = await startService();
    const other = await adminToken(unset.baseUrl, "boss", "boss@cs.toronto.edu", "maintainer");
    const unavailable = await fetch(`${unset.baseUrl}/slack/channels/check?names=general`, {
      headers: { Authorization: `Bearer ${other}` },
    });
    expect(unavailable.status).toBe(503);
  });

  it("rejects service-principal writes to governed member fields with no partial write", async () => {
    const { baseUrl } = await startService();
    seedMember(baseUrl, "target", {
      name: "Target",
      email: "target@cs.toronto.edu",
      privilege_level: "member",
    });
    const governed: Array<Record<string, unknown>> = [
      { privilege_level: "admin" },
      { status: "inactive" },
      { email: "moved@cs.toronto.edu" },
      { access_overrides: { read_sensitive_info: true } },
    ];
    for (const patch of governed) {
      const res = await fetch(`${baseUrl}/lab/members/target`, {
        method: "PUT",
        headers: serviceHeaders({ "Content-Type": "application/json" }),
        // The accompanying name change must NOT land: the write is rejected wholesale.
        body: JSON.stringify({ name: "Renamed", ...patch }),
      });
      expect(res.status).toBe(400);
      const body = (await res.json()) as { error: { message: string } };
      expect(body.error.message).toContain("cannot be changed");
    }
    const members = (await (
      await fetch(`${baseUrl}/lab/members`, { headers: serviceHeaders() })
    ).json()) as { members: Array<{ id: string; name: string; privilege_level: string }> };
    const target = members.members.find((m) => m.id === "target");
    expect(target?.name).toBe("Target");
    expect(target?.privilege_level).toBe("member");
  });

  it("keeps full governance writes for a maintainer session, and refuses them to a plain admin", async () => {
    const { baseUrl } = await startService();
    const admin = await adminToken(baseUrl, "deputy", "deputy@cs.toronto.edu");
    const maintainer = await adminToken(baseUrl, "boss", "boss@cs.toronto.edu", "maintainer");
    seedMember(baseUrl, "grantee", {
      name: "Grantee",
      email: "grantee@cs.toronto.edu",
      privilege_level: "member",
    });
    const grant = (token: string) =>
      fetch(`${baseUrl}/lab/members/grantee`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Grantee",
          email: "grantee@cs.toronto.edu",
          privilege_level: "admin",
          status: "active",
        }),
      });
    const refused = await grant(admin);
    expect(refused.status).toBe(403);
    const res = await grant(maintainer);
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      id: "grantee",
      privilege_level: "admin",
    });
  });

  it("denies the service principal on settings, sensitive-info, and registration decisions", async () => {
    const { baseUrl } = await startService();
    const approveId = await pendingClaim(baseUrl, "ap", "ap@cs.toronto.edu");
    const rejectId = await pendingClaim(baseUrl, "rj", "rj@cs.toronto.edu");

    const settings = await fetch(`${baseUrl}/settings`, {
      method: "PUT",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ paper_escalation_business_days: 5 }),
    });
    expect(settings.status).toBe(403);
    await expect(settings.json()).resolves.toEqual({ error: { message: SERVICE_DENIED } });

    const sensitiveGet = await fetch(`${baseUrl}/sensitive-info`, { headers: serviceHeaders() });
    expect(sensitiveGet.status).toBe(403);
    await expect(sensitiveGet.json()).resolves.toEqual({ error: { message: SERVICE_DENIED } });

    const sensitivePut = await fetch(`${baseUrl}/sensitive-info`, {
      method: "PUT",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ markdown: "# secrets" }),
    });
    expect(sensitivePut.status).toBe(403);

    const approve = await fetch(`${baseUrl}/auth/registrations/${approveId}/approve`, {
      method: "POST",
      headers: serviceHeaders(),
    });
    expect(approve.status).toBe(403);
    await expect(approve.json()).resolves.toEqual({ error: { message: SERVICE_DENIED } });

    const reject = await fetch(`${baseUrl}/auth/registrations/${rejectId}/reject`, {
      method: "POST",
      headers: serviceHeaders(),
    });
    expect(reject.status).toBe(403);

    // The denied approve/reject left both registrations pending: neither account can log in.
    const stillPending = (await listPending(baseUrl)).map((entry) => entry.member_id);
    expect(stillPending).toContain("ap");
    expect(stillPending).toContain("rj");
  });

  it("keeps settings, sensitive-info, and registration decisions for a genuine admin session", async () => {
    const { baseUrl } = await startService();
    const token = await adminToken(baseUrl, "boss", "boss@cs.toronto.edu");
    const adminHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    // Registration decisions are the PI's, so this admin is named PI first.
    await namePi(baseUrl, token, "boss");
    const approveId = await pendingClaim(baseUrl, "ap", "ap@cs.toronto.edu");
    const rejectId = await pendingClaim(baseUrl, "rj", "rj@cs.toronto.edu");

    const settings = await fetch(`${baseUrl}/settings`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ paper_escalation_business_days: 5 }),
    });
    expect(settings.status).toBe(200);

    const sensitiveGet = await fetch(`${baseUrl}/sensitive-info`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(sensitiveGet.status).toBe(200);

    const sensitivePut = await fetch(`${baseUrl}/sensitive-info`, {
      method: "PUT",
      headers: adminHeaders,
      body: JSON.stringify({ markdown: "# secrets" }),
    });
    expect(sensitivePut.status).toBe(200);

    const approve = await fetch(`${baseUrl}/auth/registrations/${approveId}/approve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(approve.status).toBe(200);

    const reject = await fetch(`${baseUrl}/auth/registrations/${rejectId}/reject`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(reject.status).toBe(200);
  });

  it("denies the service principal on /nudges/send", async () => {
    const { baseUrl } = await startService();
    seedMember(baseUrl, "target", { name: "Target", slack_user_id: "U1" });
    const res = await fetch(`${baseUrl}/nudges/send`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        channel: "slack",
        recipient_member_ids: ["target"],
        message: "hi",
      }),
    });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ error: { message: SERVICE_DENIED } });
  });

  it("lets a genuine admin session send a member nudge, which executes immediately with no separate approval step", async () => {
    const executor = { execute: async () => ({ handled: true }) };
    const { baseUrl } = await startService({ executor });
    const token = await adminToken(baseUrl, "boss", "boss@cs.toronto.edu");
    seedMember(baseUrl, "target", { name: "Target", slack_user_id: "U1" });
    const res = await fetch(`${baseUrl}/nudges/send`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        channel: "slack",
        recipient_member_ids: ["target"],
        message: "Reminder: submit your update.",
      }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      created: Array<{ status: string; approval_requirement: { requires_approval: boolean } }>;
      skipped: unknown[];
    };
    expect(body.created).toHaveLength(1);
    expect(body.created[0]?.status).toBe("executed");
    expect(body.created[0]?.approval_requirement.requires_approval).toBe(false);
    expect(body.skipped).toEqual([]);
  });

  it("reaches an alumnus from /nudges/send only when the admin sets admin_override", async () => {
    const executor = { execute: async () => ({ handled: true }) };
    const { baseUrl } = await startService({ executor });
    const token = await adminToken(baseUrl, "boss", "boss@cs.toronto.edu");
    seedMember(baseUrl, "alum", {
      name: "Alum",
      slack_user_id: "U1",
      member_type: "alumni",
      receives_nudges: false,
    });
    const send = (extra: Record<string, unknown>) =>
      fetch(`${baseUrl}/nudges/send`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          channel: "slack",
          recipient_member_ids: ["alum"],
          message: "A note from the lab.",
          ...extra,
        }),
      }).then((res) => res.json() as Promise<{ created: unknown[]; skipped: unknown[] }>);
    await expect(send({})).resolves.toMatchObject({
      created: [],
      skipped: [{ member_id: "alum", reason: "member is alumni" }],
    });
    const overridden = await send({ admin_override: true });
    expect(overridden.created).toHaveLength(1);
    expect(overridden.skipped).toEqual([]);
  });

  // What a member writes about their health or family is written for one reader, but /lab/members
  // serves whole records to every signed-in member. These pin the boundary rule.
  it("hides a member's personal circumstances from other members", async () => {
    const { baseUrl } = await startService();
    seedMember(baseUrl, "ada", {
      name: "Ada",
      personal_circumstances: "caring for a parent on Fridays",
    });
    const res = await fetch(`${baseUrl}/lab/members`, { headers: serviceHeaders() });
    const body = (await res.json()) as { members: Array<Record<string, unknown>> };
    const ada = body.members.find((member) => member.id === "ada")!;
    // The service principal drives agent tool calls for whoever is chatting, so it is not entitled.
    expect(ada.name).toBe("Ada");
    expect("personal_circumstances" in ada).toBe(false);
  });

  // A schedule says when someone is away, which course is eating their term, that they are interning
  // elsewhere, and -- in the overall note -- whatever they wrote up for the admins. Planning data for
  // the people who plan, not roster data for the whole lab.
  it("hides another member's schedule from a plain member, and shows it to an admin", async () => {
    const { baseUrl } = await startService();
    const schedule = {
      availability: [{ start: "2026-03-02", end: "2026-03-15", hours_per_week: 20 }],
      time_off: [
        {
          start: "2026-04-01",
          end: "2026-04-07",
          kind: "vacation",
          availability: "none",
        },
      ],
      milestones: [{ date: "2026-05-01", label: "Defence" }],
      availability_notes: "Carer on alternating weeks.",
    };
    seedMember(baseUrl, "ada", {
      name: "Ada",
      email: "ada@cs.toronto.edu",
      privilege_level: "member",
      ...schedule,
    });
    seedMember(baseUrl, "peer", {
      name: "Peer",
      email: "peer@cs.toronto.edu",
      privilege_level: "member",
    });
    seedMember(baseUrl, "boss", {
      name: "Boss",
      email: "boss@cs.toronto.edu",
      privilege_level: "admin",
    });

    const rosterFor = async (email: string, memberId: string) => {
      await approveClaim(baseUrl, memberId, email);
      const token = await loginToken(baseUrl, email);
      const res = await fetch(`${baseUrl}/lab/members`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = (await res.json()) as {
        members: Array<Record<string, unknown>>;
      };
      return body.members;
    };

    const asPeer = await rosterFor("peer@cs.toronto.edu", "peer");
    const adaToPeer = asPeer.find((member) => member.id === "ada")!;
    // Still on the roster -- this is a field rule, not a row rule.
    expect(adaToPeer.name).toBe("Ada");
    for (const field of ["availability", "time_off", "milestones", "availability_notes"]) {
      expect(field in adaToPeer).toBe(false);
    }
    // Their own schedule is still theirs to read.
    const peerSelf = asPeer.find((member) => member.id === "peer")!;
    expect(peerSelf.id).toBe("peer");

    const asAdmin = await rosterFor("boss@cs.toronto.edu", "boss");
    const adaToAdmin = asAdmin.find((member) => member.id === "ada")!;
    expect(adaToAdmin.availability_notes).toBe("Carer on alternating weeks.");
    expect(adaToAdmin.availability).toHaveLength(1);
    expect(adaToAdmin.milestones).toHaveLength(1);

    // The service principal drives the availability importer and the scheduling tools, so unlike
    // personal_circumstances it keeps the schedule.
    const asService = await fetch(`${baseUrl}/lab/members`, {
      headers: serviceHeaders(),
    });
    const adaToService = (
      (await asService.json()) as { members: Array<Record<string, unknown>> }
    ).members.find((member) => member.id === "ada")!;
    expect(adaToService.availability).toHaveLength(1);
  });

  // Checklist progress, per-field provenance and resolved grants are bookkeeping for the member and
  // the admins, and most of a record's bytes. A peer's roster read carries none of them.
  it("keeps onboarding, provenance and access off a peer's roster read", async () => {
    const { baseUrl } = await startService();
    for (const [id, privilege] of [
      ["ada", "member"],
      ["peer", "member"],
      ["boss", "admin"],
    ] as const) {
      seedMember(baseUrl, id, {
        name: id,
        email: `${id}@cs.toronto.edu`,
        privilege_level: privilege,
      });
    }
    const tokens = new Map<string, string>();
    for (const id of ["peer", "boss"]) {
      await approveClaim(baseUrl, id, `${id}@cs.toronto.edu`);
      tokens.set(id, await loginToken(baseUrl, `${id}@cs.toronto.edu`));
    }
    const readAs = async (id: string, path: string) => {
      const token = tokens.get(id)!;
      const res = await fetch(`${baseUrl}${path}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      return (await res.json()) as {
        members: Array<Record<string, unknown>>;
        self?: Record<string, unknown>;
      };
    };
    const owned = ["onboarding", "field_provenance", "access"];

    for (const path of ["/lab/members", "/lab/members?view=summary", "/lab/members?limit=10"]) {
      const asPeer = await readAs("peer", path);
      const ada = asPeer.members.find((member) => member.id === "ada")!;
      expect(ada.name, path).toBe("ada");
      for (const field of owned) {
        expect(field in ada, `${path} ${field}`).toBe(false);
      }
      if (!path.includes("limit=")) {
        const own = asPeer.members.find((member) => member.id === "peer")!;
        expect(own.access ?? asPeer.self?.access, path).toBeDefined();
      }

      const asAdmin = await readAs("boss", path);
      const adaToAdmin = asAdmin.members.find((member) => member.id === "ada")!;
      expect(adaToAdmin.onboarding, path).toBeDefined();
    }
  });

  it("pages the roster as card summaries, not full records", async () => {
    const { baseUrl } = await startService();
    for (const [id, privilege] of [
      ["ada", "member"],
      ["boss", "admin"],
    ] as const) {
      seedMember(baseUrl, id, {
        name: id,
        email: `${id}@cs.toronto.edu`,
        privilege_level: privilege,
      });
    }
    await approveClaim(baseUrl, "boss", "boss@cs.toronto.edu");
    const token = await loginToken(baseUrl, "boss@cs.toronto.edu");
    const res = await fetch(`${baseUrl}/lab/members?limit=10&offset=0`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      members: Array<Record<string, unknown> & { onboarding?: { steps: object[] } }>;
      total: number;
      limit: number;
      offset: number;
    };
    expect(body).toMatchObject({ total: 2, limit: 10, offset: 0 });
    const ada = body.members.find((member) => member.id === "ada")!;
    expect(ada.email).toBe("ada@cs.toronto.edu");
    expect(ada).not.toHaveProperty("field_provenance");
    expect(ada).not.toHaveProperty("access");
    // Step states only: the admin panel checks `{ id, status }`, the copy stays in the catalog.
    expect(ada.onboarding).toEqual({ steps: expect.any(Array) });
    expect(ada.onboarding!.steps.length).toBeGreaterThan(0);
    for (const step of ada.onboarding!.steps) {
      expect(Object.keys(step).toSorted()).toEqual(["id", "status"]);
    }
  });

  it("lets a member write, and clear, the overall note on their own schedule", async () => {
    const { baseUrl } = await startService();
    seedMember(baseUrl, "ada", {
      name: "Ada",
      email: "ada@cs.toronto.edu",
      privilege_level: "member",
    });
    await approveClaim(baseUrl, "ada", "ada@cs.toronto.edu");
    const token = await loginToken(baseUrl, "ada@cs.toronto.edu");
    const headers = {
      Authorization: `Bearer ${token}`,
      "Content-Type": "application/json",
    };

    const save = await fetch(`${baseUrl}/lab/members/ada`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ availability_notes: "Visa interview may move." }),
    });
    expect(save.status).toBe(200);
    await expect(save.json()).resolves.toMatchObject({
      availability_notes: "Visa interview may move.",
    });

    // An emptied box means "nothing to explain", so the field goes rather than storing a blank an
    // admin would read as something written.
    const cleared = await fetch(`${baseUrl}/lab/members/ada`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ availability_notes: "   " }),
    });
    expect(cleared.status).toBe(200);
    expect("availability_notes" in ((await cleared.json()) as Record<string, unknown>)).toBe(false);
  });

  it("reports members with incomplete mandatory profile fields to any caller", async () => {
    const { baseUrl } = await startService();
    seedMember(baseUrl, "blank", { name: "Blank" }, false);
    const res = await fetch(`${baseUrl}/members/mandatory-fields-incomplete`, {
      headers: serviceHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { members: Array<{ id: string; missing_fields: string[] }> };
    expect(body.members.map((member) => member.id)).toEqual(["blank"]);
    expect(body.members[0]?.missing_fields).toContain("cv_url");
  });

  it("shows a member who is not an admin only their own incomplete fields", async () => {
    const { baseUrl } = await startService();
    seedMember(baseUrl, "blank", { name: "Blank" });
    seedMember(baseUrl, "plain", {
      name: "Plain",
      email: "plain@cs.toronto.edu",
      privilege_level: "member",
    });
    await approveClaim(baseUrl, "plain", "plain@cs.toronto.edu");
    const token = await loginToken(baseUrl, "plain@cs.toronto.edu");
    const res = await fetch(`${baseUrl}/members/mandatory-fields-incomplete`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { members: Array<{ id: string }> };
    // The profile gate only lets a complete member this far, so their own row is gone too;
    // what matters is that Blank's incomplete row is not shown to them.
    expect(body.members.map((member) => member.id)).toEqual([]);
  });

  it("lets the service principal (unlike /nudges/send) run the daily mandatory-fields reminder, since it takes no caller-supplied content", async () => {
    const executor = { execute: async () => ({ handled: true }) };
    const { baseUrl } = await startService({ executor });
    seedMember(baseUrl, "blank", { name: "Blank", slack_user_id: "U1" }, false);
    const res = await fetch(`${baseUrl}/members/mandatory-fields-reminder/run`, {
      method: "POST",
      headers: serviceHeaders(),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { created: unknown[]; skipped: unknown[] };
    expect(body.created).toHaveLength(1);
    expect(body.skipped).toEqual([]);
  });

  it("still refuses an anonymous caller on the mandatory-fields reminder run", async () => {
    const { baseUrl } = await startService();
    const res = await fetch(`${baseUrl}/members/mandatory-fields-reminder/run`, {
      method: "POST",
    });
    expect(res.status).toBe(401);
  });

  it("runs profile-photo review reminders for the service principal, using only server-computed targeting/message", async () => {
    const executor = { execute: async () => ({ handled: true }) };
    const { baseUrl } = await startService({
      executor,
      reviewSlackProfilePhoto: async ({ slackUserId }) => ({
        compliant: slackUserId === "U-GOOD",
        issues: slackUserId === "U-GOOD" ? [] : ["background_not_clean"],
        summary: slackUserId === "U-GOOD" ? "Looks good." : "Background is noisy.",
        source: "ai",
      }),
    });
    seedMember(baseUrl, "bad", { name: "Bad", slack_user_id: "U-BAD", status: "active" });
    seedMember(baseUrl, "good", { name: "Good", slack_user_id: "U-GOOD", status: "active" });
    type PhotoRun = {
      dry_run: boolean;
      count: number;
      reviewed: number;
      non_compliant: number;
      nudges_created: number;
    };
    // A body-less POST is a preview: nothing is sent.
    const preview = await fetch(`${baseUrl}/profile-photo/review/run`, {
      method: "POST",
      headers: serviceHeaders(),
    });
    expect(preview.status).toBe(200);
    const previewBody = (await preview.json()) as PhotoRun;
    expect(previewBody.dry_run).toBe(true);
    expect(previewBody.count).toBe(1);
    expect(previewBody.nudges_created).toBe(0);

    const mismatch = await fetch(`${baseUrl}/profile-photo/review/run`, {
      method: "POST",
      headers: { ...serviceHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ dry_run: false, confirm: 5 }),
    });
    expect(mismatch.status).toBe(409);

    const res = await fetch(`${baseUrl}/profile-photo/review/run`, {
      method: "POST",
      headers: { ...serviceHeaders(), "content-type": "application/json" },
      body: JSON.stringify({ dry_run: false, confirm: previewBody.count }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as PhotoRun;
    expect(body.dry_run).toBe(false);
    expect(body.reviewed).toBe(2);
    expect(body.non_compliant).toBe(1);
    expect(body.nudges_created).toBe(1);
  });

  it("lets a signed-in member polish and apply their own Slack profile photo variant", async () => {
    const { baseUrl } = await startService({
      executor: {
        execute: async (proposal) => ({ handled: proposal.type === "slack.profile_photo_update" }),
      },
      polishSlackProfilePhoto: async () => ({
        image_data_url: "data:image/png;base64,aGVsbG8=",
      }),
    });
    seedMember(baseUrl, "sam", {
      name: "Sam",
      email: "sam@cs.toronto.edu",
      slack_user_id: "U-SAM",
      status: "active",
    });
    await approveClaim(baseUrl, "sam", "sam@cs.toronto.edu");
    const token = await loginToken(baseUrl, "sam@cs.toronto.edu");

    const polished = await fetch(`${baseUrl}/profile-photo/polish`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: "{}",
    });
    expect(polished.status).toBe(200);
    const polishedBody = (await polished.json()) as { variant: { id: string } };
    const apply = await fetch(`${baseUrl}/profile-photo/apply`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ variant_id: polishedBody.variant.id }),
    });
    expect(apply.status).toBe(200);
  });

  async function proposeSlackMessage(baseUrl: string): Promise<{ id: string; hash: string }> {
    const res = await fetch(`${baseUrl}/proposals`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ type: "slack.send_message", summary: "Ping the channel" }),
    });
    const body = (await res.json()) as { id: string; payload_hash: string };
    return { id: body.id, hash: body.payload_hash };
  }

  it("refuses to record an approval from the service principal", async () => {
    const { baseUrl } = await startService();
    const proposal = await proposeSlackMessage(baseUrl);

    const res = await fetch(`${baseUrl}/approvals/${proposal.id}/approve`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ payload_hash: proposal.hash, approver_role: "admin" }),
    });

    // An approval has to name a person, and every agent tool call shares this one principal.
    expect(res.status).toBe(403);
  });

  it("answers a connector refusal as 500 with its message, never a 502 a tunnel would swallow", async () => {
    // Cloudflare replaces an origin 502 with its own CORS-less page, so a refused write reached the
    // Control UI as "Couldn't reach the AdminBot service" and the refusal itself was lost.
    const { baseUrl } = await startService({
      executor: {
        execute: async () => {
          throw new Error(
            "Google API error (400 badRequest): You are trying to edit a protected cell",
          );
        },
      },
    });
    const token = await adminToken(baseUrl, "boss", "boss@cs.toronto.edu");
    const proposal = await proposeSlackMessage(baseUrl);
    const approved = await fetch(`${baseUrl}/approvals/${proposal.id}/approve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ payload_hash: proposal.hash, approver_role: "admin" }),
    });
    expect(approved.status).toBe(200);

    const executed = await fetch(`${baseUrl}/actions/${proposal.id}/execute`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ idempotency_key: "k1", dry_run: false }),
    });

    expect(executed.status).toBe(500);
    await expect(executed.json()).resolves.toEqual({
      error: {
        message: "Google API error (400 badRequest): You are trying to edit a protected cell",
      },
    });
  });

  it("lets a member tick off their own onboarding step but not someone else's", async () => {
    const { baseUrl } = await startService();
    seedMember(baseUrl, "sam", { name: "Sam", email: "sam@cs.toronto.edu" });
    await approveClaim(baseUrl, "sam", "sam@cs.toronto.edu");
    const token = await loginToken(baseUrl, "sam@cs.toronto.edu");
    seedMember(baseUrl, "other", { name: "Other" });

    const own = await fetch(`${baseUrl}/lab/members/sam/onboarding/linkedin`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ complete: true }),
    });
    expect(own.status).toBe(200);
    await expect(own.json()).resolves.toMatchObject({
      onboarding: {
        steps: expect.arrayContaining([
          expect.objectContaining({ id: "linkedin", status: "complete" }),
        ]),
      },
    });

    const someoneElse = await fetch(`${baseUrl}/lab/members/other/onboarding/linkedin`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ complete: true }),
    });
    expect(someoneElse.status).toBe(403);
  });

  it("refuses to fan out an onboarding nudge for the service principal", async () => {
    const { baseUrl } = await startService();
    seedMember(baseUrl, "sam", { name: "Sam", slack_user_id: "U1" });

    const res = await fetch(`${baseUrl}/onboarding/linkedin/nudge`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ channel: "slack" }),
    });

    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toEqual({ error: { message: SERVICE_DENIED } });
  });

  it("lets a real admin nudge everyone who still owes the LinkedIn step", async () => {
    const executor = { execute: async () => ({ handled: true }) };
    const { baseUrl } = await startService({ executor });
    const token = await adminToken(baseUrl, "boss", "boss@cs.toronto.edu");
    seedMember(baseUrl, "sam", { name: "Sam", slack_user_id: "U1" });
    seedMember(baseUrl, "kai", { name: "Kai", slack_user_id: "U2" });
    seedMember(baseUrl, "gone", { name: "Gone", slack_user_id: "U3", status: "alumni" });

    await fetch(`${baseUrl}/lab/members/kai/onboarding/linkedin`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ complete: true }),
    });

    const res = await fetch(`${baseUrl}/onboarding/linkedin/nudge`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ channel: "slack" }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { created: Array<{ target?: { target?: string } }> };
    // kai already did it, gone is alumni, boss has no slack id -- only sam is nudged.
    expect(body.created.map((proposal) => proposal.target?.target)).toEqual(["U1"]);
  });

  it("records the approver from the session, not from the request body", async () => {
    const { baseUrl } = await startService();
    const token = await adminToken(baseUrl, "boss", "boss@cs.toronto.edu");
    const proposal = await proposeSlackMessage(baseUrl);

    const res = await fetch(`${baseUrl}/approvals/${proposal.id}/approve`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        payload_hash: proposal.hash,
        approver_role: "admin",
        approver_id: "somebody-else",
      }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      status: string;
      approvals: Array<{ approver_role: string; approver_id?: string }>;
    };
    expect(body.approvals).toEqual([
      expect.objectContaining({ approver_role: "admin", approver_id: "boss" }),
    ]);
    expect(body.status).toBe("approved");
  });

  it("records the remover from the session, not from the request body", async () => {
    const { baseUrl, mock } = await startService();
    const token = await adminToken(baseUrl, "boss", "boss@cs.toronto.edu");
    const proposal = await proposeSlackMessage(baseUrl);

    const res = await fetch(`${baseUrl}/proposals/${proposal.id}/remove`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ actor: "somebody-else", note: "duplicate" }),
    });

    expect(res.status).toBe(200);
    expect(mock.service.listAuditEvents()).toContainEqual(
      expect.objectContaining({
        type: "proposal.removed",
        actor: "boss",
        details: expect.objectContaining({ note: "duplicate" }),
      }),
    );
  });
});

// Member-side surface: a plain member signs into the same Control UI as an admin, so every
// governance surface has to be denied at the HTTP layer rather than only hidden in the nav.
// The service principal is denied on the act-on-pending routes specifically because it is the
// identity every AdminBot *chat* tool call runs as — allowing it there would let any member
// drive a privileged action just by asking the agent to.
describe("AdminBot member-side restrictions", () => {
  // The act-on-pending routes are deliberately spread across three prefixes.
  const approvalRoutes = [
    "/approvals/any-action/approve",
    "/actions/any-action/execute",
    "/proposals/any-action/remove",
  ];

  async function memberToken(baseUrl: string): Promise<string> {
    seedMember(baseUrl, "plain", {
      name: "Plain Member",
      email: "plain@cs.toronto.edu",
      privilege_level: "member",
    });
    await approveClaim(baseUrl, "plain", "plain@cs.toronto.edu");
    return await loginToken(baseUrl, "plain@cs.toronto.edu");
  }

  it("hides the pending-action queue and lab settings from a plain member", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl);
    const headers = { Authorization: `Bearer ${token}` };

    const pending = await fetch(`${baseUrl}/proposals/pending`, { headers });
    expect(pending.status).toBe(403);

    const counts = await fetch(`${baseUrl}/admin/queue-counts`, { headers });
    expect(counts.status).toBe(403);

    const settings = await fetch(`${baseUrl}/settings`, { headers });
    expect(settings.status).toBe(403);
  });

  it("denies a plain member acting on pending actions", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    for (const path of approvalRoutes) {
      const res = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(403);
    }
  });

  it("denies the service principal acting on pending actions, blocking chat-driven approvals", async () => {
    const { baseUrl } = await startService();

    for (const path of approvalRoutes) {
      const res = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: serviceHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(403);
    }
  });

  it("still lets a genuine admin session act on pending actions", async () => {
    const { baseUrl } = await startService();
    seedMember(baseUrl, "boss", {
      name: "Boss",
      email: "boss@cs.toronto.edu",
      privilege_level: "admin",
    });
    await approveClaim(baseUrl, "boss", "boss@cs.toronto.edu");
    const token = await loginToken(baseUrl, "boss@cs.toronto.edu");
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

    // The action id does not exist, so the service answers 404 — the point is that the
    // privilege guard let the request through instead of short-circuiting with 403.
    for (const path of approvalRoutes) {
      const res = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers,
        body: JSON.stringify({}),
      });
      expect(res.status).not.toBe(403);
    }

    const pending = await fetch(`${baseUrl}/proposals/pending`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(pending.status).toBe(200);

    // The dashboard's counts agree with the queues they summarize.
    const counts = await fetch(`${baseUrl}/admin/queue-counts`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(counts.status).toBe(200);
    const { proposals } = (await pending.json()) as { proposals: unknown[] };
    expect(await counts.json()).toEqual({ pending_proposals: proposals.length, email_reviews: 0 });
  });

  it("keeps other people's papers and paper deletion out of a plain member's reach", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    await fetch(`${baseUrl}/papers/some-paper`, {
      method: "PUT",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        title: "Someone else's paper",
        authors: ["Other Person"],
        current_step: "overleaf_writing",
      }),
    });

    const write = await fetch(`${baseUrl}/papers/some-paper`, {
      method: "PUT",
      headers,
      body: JSON.stringify({ title: "Rewritten" }),
    });
    expect(write.status).toBe(403);

    const remove = await fetch(`${baseUrl}/papers/some-paper`, { method: "DELETE", headers });
    expect(remove.status).toBe(403);

    // Members still read the roster and paper list — those are the member-side dashboard.
    const members = await fetch(`${baseUrl}/lab/members`, { headers });
    expect(members.status).toBe(200);
    const papers = await fetch(`${baseUrl}/papers`, { headers });
    expect(papers.status).toBe(200);
  });
});

// The automatic per-member gateway-pairing path: a member's own login session authorizes their
// browser device, and the injected approver caps the granted scopes at their privilege. This is
// what makes member-side gateway enforcement automatic (no manual token handout) while denying the
// shared service principal, which must never be able to pair itself a write-scoped device.
// The onboarding checklist is reading material, so a step only completes when the member says they
// have read it. Acknowledgement is per-member and self-service: the body names a step, never a
// person, so there is no path to marking someone else's checklist.
describe("onboarding acknowledgement", () => {
  async function signedInMember(baseUrl: string): Promise<string> {
    seedMember(baseUrl, "newbie", {
      name: "Newbie",
      email: "newbie@cs.toronto.edu",
      privilege_level: "member",
    });
    await approveClaim(baseUrl, "newbie", "newbie@cs.toronto.edu");
    return await loginToken(baseUrl, "newbie@cs.toronto.edu");
  }

  async function ack(baseUrl: string, token: string, stepId: string) {
    return await fetch(`${baseUrl}/onboarding/ack`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ step_id: stepId }),
    });
  }

  it("marks a step read and moves the current step to the next unread one", async () => {
    const { baseUrl } = await startService();
    const token = await signedInMember(baseUrl);

    const before = (await (
      await fetch(`${baseUrl}/auth/session`, { headers: { Authorization: `Bearer ${token}` } })
    ).json()) as { member: { onboarding: { steps: Array<{ id: string; status: string }> } } };
    const currentOf = (onboarding: { steps: Array<{ id: string; status: string }> }) =>
      onboarding.steps.find((step) => step.status === "current")?.id;
    const firstStepId = currentOf(before.member.onboarding)!;

    const res = await ack(baseUrl, token, firstStepId);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      onboarding: {
        steps: Array<{ id: string; status: string; acknowledged_at?: string }>;
      };
    };
    const acknowledged = body.onboarding.steps.find((step) => step.id === firstStepId);
    expect(acknowledged?.status).toBe("complete");
    expect(acknowledged?.acknowledged_at).toBeTruthy();
    expect(currentOf(body.onboarding)).not.toBe(firstStepId);
  });

  it("persists the acknowledgement on the member record", async () => {
    const { baseUrl } = await startService();
    const token = await signedInMember(baseUrl);
    await ack(baseUrl, token, "profile_photo");

    const session = (await (
      await fetch(`${baseUrl}/auth/session`, { headers: { Authorization: `Bearer ${token}` } })
    ).json()) as { member: { onboarding: { steps: Array<{ id: string; status: string }> } } };
    const step = session.member.onboarding.steps.find((entry) => entry.id === "profile_photo");
    expect(step?.status).toBe("complete");
  });

  it("rejects an unknown step and an anonymous caller", async () => {
    const { baseUrl } = await startService();
    const token = await signedInMember(baseUrl);

    expect((await ack(baseUrl, token, "not-a-step")).status).toBe(404);
    expect((await ack(baseUrl, token, "")).status).toBe(400);

    const anonymous = await fetch(`${baseUrl}/onboarding/ack`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ step_id: "profile_photo" }),
    });
    expect(anonymous.status).toBe(401);
  });

  it("denies the shared service principal", async () => {
    const { baseUrl } = await startService();
    const res = await fetch(`${baseUrl}/onboarding/ack`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ step_id: "profile_photo" }),
    });
    expect(res.status).toBe(401);
  });
});

// Authors filing and maintaining their own submissions. Ownership is the whole boundary here: the
// board stays shared, but a member's write is confined to papers they filed or are named on, and to
// the descriptive fields (governance -- mentor, checklist, reminder cadence -- stays admin-only).
describe("member-authored papers", () => {
  async function tokenFor(
    baseUrl: string,
    id: string,
    name: string,
    privilegeLevel: "member" | "admin" = "member",
  ): Promise<string> {
    seedMember(baseUrl, id, {
      name,
      email: `${id}@cs.toronto.edu`,
      privilege_level: privilegeLevel,
    });
    await approveClaim(baseUrl, id, `${id}@cs.toronto.edu`);
    return await loginToken(baseUrl, `${id}@cs.toronto.edu`);
  }

  function memberHeaders(token: string): Record<string, string> {
    return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  }

  async function putPaper(
    baseUrl: string,
    paperId: string,
    headers: Record<string, string>,
    body: Record<string, unknown>,
  ) {
    return await fetch(`${baseUrl}/papers/${paperId}`, {
      method: "PUT",
      headers,
      body: JSON.stringify(body),
    });
  }

  it("lets a member file a paper and stamps them as the submitter", async () => {
    const { baseUrl } = await startService();
    const token = await tokenFor(baseUrl, "ada", "Ada Author");

    const res = await putPaper(baseUrl, "ada-paper", memberHeaders(token), {
      title: "Sparse world models",
      authors: ["Ada Author"],
      current_step: "overleaf_writing",
      artifacts: { conference: "NeurIPS 2026", topic: "World models" },
    });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      id: "ada-paper",
      title: "Sparse world models",
      submitted_by_member_id: "ada",
      artifacts: { conference: "NeurIPS 2026" },
    });
  });

  it("lets the submitter edit it again without re-stamping ownership", async () => {
    const { baseUrl } = await startService();
    const token = await tokenFor(baseUrl, "ada", "Ada Author");
    await putPaper(baseUrl, "ada-paper", memberHeaders(token), {
      title: "Draft",
      authors: ["Ada Author"],
      current_step: "brainstorming_docs",
    });

    const res = await putPaper(baseUrl, "ada-paper", memberHeaders(token), {
      title: "Sparse world models",
      authors: ["Ada Author", "Bo Coauthor"],
      current_step: "submission",
      artifacts: { conference: "ICML 2026" },
    });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      title: "Sparse world models",
      current_step: "submission",
      submitted_by_member_id: "ada",
      artifacts: { conference: "ICML 2026" },
    });
  });

  it("persists acceptance details from an author session", async () => {
    const { baseUrl } = await startService();
    const token = await tokenFor(baseUrl, "ada", "Ada Author");
    await putPaper(baseUrl, "ada-paper", memberHeaders(token), {
      title: "Sparse world models",
      authors: ["Ada Author"],
      current_step: "submission",
    });

    // Refused until the paper has an Overleaf link on file, then taken.
    const refused = await putPaper(baseUrl, "ada-paper", memberHeaders(token), {
      venue_decision: "accept",
    });
    expect(refused.status).toBe(400);
    const linked = await fetch(`${baseUrl}/papers/ada-paper/slots/overleaf_view`, {
      method: "PUT",
      headers: memberHeaders(token),
      body: JSON.stringify({ url: "https://www.overleaf.com/read/xzqvbnmklpqr" }),
    });
    expect(linked.status).toBe(200);

    const res = await putPaper(baseUrl, "ada-paper", memberHeaders(token), {
      venue_decision: "accept",
      accepted_venue: "ICLR 2027",
      accepted_year: 2027,
      is_archival: true,
      presentation_type: "spotlight",
    });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      venue_decision: "accept",
      accepted_venue: "ICLR 2027",
      accepted_year: 2027,
      is_archival: true,
      presentation_type: "spotlight",
    });
  });

  it("lets an authenticated admin record a decision on another member's paper", async () => {
    const { baseUrl } = await startService();
    const adminToken = await tokenFor(baseUrl, "admin", "Admin User", "admin");
    await putPaper(baseUrl, "lab-paper", serviceHeaders({ "Content-Type": "application/json" }), {
      title: "Lab paper",
      authors: ["Someone Else"],
      current_step: "submission",
    });

    const res = await putPaper(baseUrl, "lab-paper", memberHeaders(adminToken), {
      title: "Lab paper",
      authors: ["Someone Else"],
      current_step: "submission",
      venue_decision: "reject",
    });

    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ venue_decision: "reject" });
  });

  it("lets a member named in the authors edit a paper an admin filed", async () => {
    const { baseUrl } = await startService();
    const token = await tokenFor(baseUrl, "bo", "Bo Coauthor");
    await putPaper(baseUrl, "lab-paper", serviceHeaders({ "Content-Type": "application/json" }), {
      title: "Lab paper",
      authors: ["Bo Coauthor"],
      current_step: "overleaf_writing",
    });

    const res = await putPaper(baseUrl, "lab-paper", memberHeaders(token), {
      title: "Lab paper v2",
      authors: ["Bo Coauthor"],
      current_step: "submission",
    });
    expect(res.status).toBe(200);
  });

  it("refuses a bare-name author match when two members share that name", async () => {
    const { baseUrl } = await startService();
    const token = await tokenFor(baseUrl, "bo", "Bo Coauthor");
    seedMember(baseUrl, "bo-two", { name: "Bo Coauthor", email: "bo-two@cs.toronto.edu" });
    await putPaper(baseUrl, "lab-paper", serviceHeaders({ "Content-Type": "application/json" }), {
      title: "Lab paper",
      authors: ["Bo Coauthor"],
      current_step: "overleaf_writing",
    });

    const res = await putPaper(baseUrl, "lab-paper", memberHeaders(token), { title: "Hijacked" });
    expect(res.status).toBe(403);
  });

  it("cannot take over someone else's paper by listing itself as an author", async () => {
    const { baseUrl } = await startService();
    const token = await tokenFor(baseUrl, "ada", "Ada Author");
    await putPaper(baseUrl, "lab-paper", serviceHeaders({ "Content-Type": "application/json" }), {
      title: "Lab paper",
      authors: ["Someone Else"],
      current_step: "overleaf_writing",
    });

    const res = await putPaper(baseUrl, "lab-paper", memberHeaders(token), {
      title: "Mine now",
      authors: ["Ada Author"],
    });
    expect(res.status).toBe(403);
  });

  it("rejects governance fields from a member write", async () => {
    const { baseUrl } = await startService();
    const token = await tokenFor(baseUrl, "ada", "Ada Author");

    for (const field of [
      { mentor_member_id: "someone" },
      { checks: { affiliation_checked: true } },
      { reminder: { escalation_after_business_days: 1 } },
      { submitted_by_member_id: "someone-else" },
    ]) {
      const res = await putPaper(baseUrl, "ada-paper", memberHeaders(token), {
        title: "Sparse world models",
        authors: ["Ada Author"],
        current_step: "overleaf_writing",
        ...field,
      });
      expect(res.status).toBe(400);
    }
  });

  it("lists only the viewer's own papers for scope=mine", async () => {
    const { baseUrl } = await startService();
    const token = await tokenFor(baseUrl, "ada", "Ada Author");
    const json = serviceHeaders({ "Content-Type": "application/json" });
    await putPaper(baseUrl, "filed", memberHeaders(token), {
      title: "Filed by Ada",
      authors: ["Someone Else"],
      current_step: "overleaf_writing",
    });
    await putPaper(baseUrl, "named", json, {
      title: "Ada by name",
      authors: ["Ada Author"],
      current_step: "overleaf_writing",
    });
    await putPaper(baseUrl, "other", json, {
      title: "Not Ada's",
      authors: ["Someone Else"],
      current_step: "overleaf_writing",
    });

    const mine = await fetch(`${baseUrl}/papers?scope=mine`, { headers: memberHeaders(token) });
    expect(mine.status).toBe(200);
    const body = (await mine.json()) as { papers: Array<{ id: string }> };
    expect(body.papers.map((paper) => paper.id).toSorted()).toEqual(["filed", "named"]);

    const service = await fetch(`${baseUrl}/papers?scope=mine`, { headers: serviceHeaders() });
    expect(service.status).toBe(400);
  });
});

describe("AdminBot device pairing approval", () => {
  type ApproverCall = { requestId: string; allowedScopes: readonly string[] };

  function fakeApprover(
    calls: ApproverCall[],
    result: import("./server.js").DevicePairingApproval = { ok: true },
  ) {
    return async (params: ApproverCall) => {
      calls.push(params);
      return result;
    };
  }

  async function seededMemberToken(
    baseUrl: string,
    id: string,
    privilege: string,
  ): Promise<string> {
    seedMember(baseUrl, id, {
      name: id,
      email: `${id}@cs.toronto.edu`,
      privilege_level: privilege,
    });
    await approveClaim(baseUrl, id, `${id}@cs.toronto.edu`);
    return await loginToken(baseUrl, `${id}@cs.toronto.edu`);
  }

  it("approves a plain member's device with read and chat scope", async () => {
    const calls: ApproverCall[] = [];
    const { baseUrl } = await startService({ devicePairingApprover: fakeApprover(calls) });
    const token = await seededMemberToken(baseUrl, "plain", "member");

    const res = await fetch(`${baseUrl}/auth/pair-device`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: "req-1" }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      approved: true,
      scopes: ["operator.read", "operator.chat"],
    });
    expect(calls).toEqual([
      { requestId: "req-1", allowedScopes: ["operator.read", "operator.chat"] },
    ]);
  });

  it("approves an admin's device with write scope", async () => {
    const calls: ApproverCall[] = [];
    const { baseUrl } = await startService({ devicePairingApprover: fakeApprover(calls) });
    const token = await seededMemberToken(baseUrl, "boss", "admin");

    const res = await fetch(`${baseUrl}/auth/pair-device`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: "req-2" }),
    });
    expect(res.status).toBe(200);
    expect(calls[0]?.allowedScopes).toEqual([
      "operator.admin",
      "operator.read",
      "operator.chat",
      "operator.write",
      "operator.approvals",
      "operator.pairing",
    ]);
  });

  it("denies the shared service principal outright", async () => {
    const calls: ApproverCall[] = [];
    const { baseUrl } = await startService({ devicePairingApprover: fakeApprover(calls) });

    const res = await fetch(`${baseUrl}/auth/pair-device`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ requestId: "req-3" }),
    });
    expect(res.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("maps a scope-exceeds-privilege rejection to 403", async () => {
    const { baseUrl } = await startService({
      devicePairingApprover: async () => ({ ok: false, reason: "scope_exceeds_privilege" }),
    });
    const token = await seededMemberToken(baseUrl, "greedy", "member");

    const res = await fetch(`${baseUrl}/auth/pair-device`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: "req-4" }),
    });
    expect(res.status).toBe(403);
  });

  it("returns 503 when no approver is configured", async () => {
    const { baseUrl } = await startService();
    const token = await seededMemberToken(baseUrl, "orphan", "member");

    const res = await fetch(`${baseUrl}/auth/pair-device`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ requestId: "req-5" }),
    });
    expect(res.status).toBe(503);
  });
});

// Minting the browser its own gateway token is what removes the last manual step: without it a
// member can only reach the gateway by holding the shared secret, so a deployment that stops
// handing that out strands them at a "paste a token" prompt.
describe("AdminBot device token issuance", () => {
  type IssuerCall = {
    deviceId: string;
    publicKey: string;
    platform?: string;
    deviceFamily?: string;
    displayName?: string;
    allowedScopes: readonly string[];
    memberId?: string;
  };

  function fakeIssuer(
    calls: IssuerCall[],
    result: import("./server.js").DeviceTokenIssuance = {
      ok: true,
      token: "device-token",
      scopes: ["operator.read", "operator.chat"],
    },
  ) {
    return async (params: IssuerCall) => {
      calls.push(params);
      return result;
    };
  }

  async function seededMemberToken(
    baseUrl: string,
    id: string,
    privilege: string,
  ): Promise<string> {
    seedMember(baseUrl, id, {
      name: id,
      email: `${id}@cs.toronto.edu`,
      privilege_level: privilege,
    });
    await approveClaim(baseUrl, id, `${id}@cs.toronto.edu`);
    return await loginToken(baseUrl, `${id}@cs.toronto.edu`);
  }

  async function postDeviceToken(baseUrl: string, token: string, body: unknown) {
    return await fetch(`${baseUrl}/auth/device-token`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("mints a read and chat token for a plain member", async () => {
    const calls: IssuerCall[] = [];
    const { baseUrl } = await startService({ deviceTokenIssuer: fakeIssuer(calls) });
    const token = await seededMemberToken(baseUrl, "plain", "member");

    const res = await postDeviceToken(baseUrl, token, {
      deviceId: "dev-1",
      publicKey: "pk-1",
      platform: "Win32",
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      token: "device-token",
      scopes: ["operator.read", "operator.chat"],
      deviceId: "dev-1",
    });
    expect(calls[0]).toMatchObject({
      deviceId: "dev-1",
      publicKey: "pk-1",
      platform: "Win32",
      allowedScopes: ["operator.read", "operator.chat"],
    });
  });

  it("passes the signed-in member's own id to the token issuer", async () => {
    const calls: IssuerCall[] = [];
    const { baseUrl } = await startService({ deviceTokenIssuer: fakeIssuer(calls) });
    const token = await seededMemberToken(baseUrl, "owner1", "member");

    const res = await postDeviceToken(baseUrl, token, {
      deviceId: "dev-owner",
      publicKey: "pk-owner",
    });
    expect(res.status).toBe(200);
    expect(calls[0]?.memberId).toBe("owner1");
  });

  it("caps an admin's token at the full operator scope set", async () => {
    const calls: IssuerCall[] = [];
    const { baseUrl } = await startService({ deviceTokenIssuer: fakeIssuer(calls) });
    const token = await seededMemberToken(baseUrl, "boss", "admin");

    const res = await postDeviceToken(baseUrl, token, { deviceId: "dev-2", publicKey: "pk-2" });
    expect(res.status).toBe(200);
    expect(calls[0]?.allowedScopes).toEqual([
      "operator.admin",
      "operator.read",
      "operator.chat",
      "operator.write",
      "operator.approvals",
      "operator.pairing",
    ]);
  });

  it("denies the shared service principal", async () => {
    const calls: IssuerCall[] = [];
    const { baseUrl } = await startService({ deviceTokenIssuer: fakeIssuer(calls) });

    const res = await fetch(`${baseUrl}/auth/device-token`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ deviceId: "dev-3", publicKey: "pk-3" }),
    });
    expect(res.status).toBe(401);
    expect(calls).toEqual([]);
  });

  it("rejects a request without a device key", async () => {
    const calls: IssuerCall[] = [];
    const { baseUrl } = await startService({ deviceTokenIssuer: fakeIssuer(calls) });
    const token = await seededMemberToken(baseUrl, "keyless", "member");

    const res = await postDeviceToken(baseUrl, token, { deviceId: "dev-4" });
    expect(res.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("reports an unsupported gateway as 501 so the browser stops retrying", async () => {
    const { baseUrl } = await startService({
      deviceTokenIssuer: async () => ({ ok: false, reason: "unsupported" as const }),
    });
    const token = await seededMemberToken(baseUrl, "nosecret", "member");

    const res = await postDeviceToken(baseUrl, token, { deviceId: "dev-5", publicKey: "pk-5" });
    expect(res.status).toBe(501);
  });

  it("returns 503 when no issuer is configured", async () => {
    const { baseUrl } = await startService();
    const token = await seededMemberToken(baseUrl, "orphan2", "member");

    const res = await postDeviceToken(baseUrl, token, { deviceId: "dev-6", publicKey: "pk-6" });
    expect(res.status).toBe(503);
  });
});

describe("anonymous reimbursement access", () => {
  const claimantDraft = {
    funder: "DCS",
    claimant_name: "Claimant",
    claimant_email: "claimant@cs.toronto.edu",
    evidence: { form_signed: true },
  };

  /** converse with a stub that answers with `draft`, returning the server-signed copy. */
  async function signedDraft(baseUrl: string): Promise<Record<string, unknown>> {
    const response = await fetch(`${baseUrl}/reimbursements/converse`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ message: "Synthetic request", messages: [] }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { draft: Record<string, unknown> };
    expect(body.draft.draft_proof).toMatch(/^[a-f0-9]{64}$/u);
    return body.draft;
  }

  it("queues only the unchanged package from the generation gate, and sends nothing unapproved", async () => {
    const executed: unknown[] = [];
    const artifacts = [
      {
        filename: "expense.xlsx",
        media_type: "application/octet-stream",
        data_base64: "ZXhwZW5zZQ==",
      },
      {
        filename: "summary.docx",
        media_type: "application/octet-stream",
        data_base64: "c3VtbWFyeQ==",
      },
    ];
    const { baseUrl, mock } = await startService({
      reimbursementWorkflow: {
        ...stubWorkflow,
        converse: async () => ({ ...stubConverse(), draft: { ...claimantDraft } }),
        generate: async () => ({ artifacts }),
      } as typeof stubWorkflow,
      executor: {
        execute: async (proposal) => {
          executed.push(proposal);
          return { handled: true };
        },
      },
    });
    seedMember(baseUrl, "claimant", { name: "Claimant", email: "claimant@cs.toronto.edu" });
    await approveClaim(baseUrl, "claimant", "claimant@cs.toronto.edu");
    const token = await loginToken(baseUrl, "claimant@cs.toronto.edu");
    mock.service.updateSettings({
      reimbursement_dcs_email: "finance@example.org",
      reimbursement_mpi_email: "mpi@example.org",
    });
    const generatedResponse = await fetch(`${baseUrl}/reimbursements/generate`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ draft: await signedDraft(baseUrl) }),
    });
    expect(generatedResponse.status).toBe(200);
    const generated = (await generatedResponse.json()) as {
      submission_proof: string;
      claimant_name: string;
      claimant_email: string;
    };
    const packageInput = {
      funder: "DCS",
      artifacts,
      submission_proof: generated.submission_proof,
      claimant_name: generated.claimant_name,
      claimant_email: generated.claimant_email,
      claimant_route: "external",
    };
    const submit = (input: unknown) =>
      fetch(`${baseUrl}/reimbursements/submit`, {
        method: "POST",
        headers: jsonHeaders({ Authorization: `Bearer ${token}` }),
        body: JSON.stringify(input),
      });
    for (const input of [
      { ...packageInput, funder: "MPI-IS" },
      { ...packageInput, artifacts: artifacts.slice(0, 1) },
      {
        ...packageInput,
        artifacts: [{ ...artifacts[0], filename: "replacement.xlsx" }, artifacts[1]],
      },
      {
        ...packageInput,
        artifacts: [{ ...artifacts[0], data_base64: "bW9kaWZpZWQ=" }, artifacts[1]],
      },
      { ...packageInput, submission_proof: "f".repeat(64) },
      // The proof binds the claimant too: swapping in another person's name breaks it.
      { ...packageInput, claimant_name: "Someone Else", claimant_email: "else@example.org" },
    ]) {
      const response = await submit(input);
      expect(response.status).toBe(422);
      await expect(response.json()).resolves.toMatchObject({
        error: { message: expect.stringContaining("Generate and review") },
      });
    }
    const accepted = await submit(packageInput);
    expect(accepted.status).toBe(200);
    await expect(accepted.json()).resolves.toMatchObject({
      status: "pending_approval",
      to: "finance@example.org",
    });
    // Queued for an admin, not mailed.
    expect(executed).toEqual([]);
  });

  it("refuses to generate from a draft the server did not sign, or one changed after signing", async () => {
    const generated: unknown[] = [];
    const { baseUrl } = await startService({
      reimbursementWorkflow: {
        ...stubWorkflow,
        converse: async () => ({ ...stubConverse(), draft: { ...claimantDraft } }),
        generate: async (input: unknown) => {
          generated.push(input);
          return { artifacts: [] };
        },
      } as typeof stubWorkflow,
    });
    const signed = await signedDraft(baseUrl);
    const forged = { ...signed, evidence: { form_signed: true, personally_incurred: true } };
    for (const draft of [{ ...claimantDraft }, forged]) {
      const response = await fetch(`${baseUrl}/reimbursements/generate`, {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({ draft }),
      });
      expect(response.status).toBe(422);
    }
    const mismatched = await fetch(`${baseUrl}/reimbursements/generate`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ draft: signed, funder: "MPI-IS" }),
    });
    expect(mismatched.status).toBe(422);
    expect(generated).toEqual([]);
  });

  it("strips evidence from an unsigned draft before the model sees it", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startService({
      reimbursementWorkflow: {
        ...stubWorkflow,
        converse: async (request: { draft?: Record<string, unknown> }) => {
          seen.push(request.draft ?? {});
          return stubConverse();
        },
      } as typeof stubWorkflow,
    });
    await fetch(`${baseUrl}/reimbursements/converse`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({
        message: "Synthetic request",
        messages: [],
        draft: { ...claimantDraft, draft_proof: "0".repeat(64) },
      }),
    });
    expect(seen[0]).not.toHaveProperty("evidence");
    expect(seen[0]).not.toHaveProperty("draft_proof");
    expect(seen[0]?.claimant_name).toBe("Claimant");
  });

  it("refuses unchecked reimbursement attachments before any external execution", async () => {
    const executed: unknown[] = [];
    const { baseUrl, mock } = await startService({
      executor: {
        execute: async (proposal) => {
          executed.push(proposal);
          return { handled: true };
        },
      },
    });
    seedMember(baseUrl, "claimant", { name: "Claimant", email: "claimant@cs.toronto.edu" });
    await approveClaim(baseUrl, "claimant", "claimant@cs.toronto.edu");
    const token = await loginToken(baseUrl, "claimant@cs.toronto.edu");
    mock.service.updateSettings({ reimbursement_dcs_email: "finance@example.org" });
    const response = await fetch(`${baseUrl}/reimbursements/submit`, {
      method: "POST",
      headers: jsonHeaders({ Authorization: `Bearer ${token}` }),
      body: JSON.stringify({
        funder: "DCS",
        artifacts: [{ filename: "unchecked.docx", data_base64: "dW5jaGVja2Vk" }],
      }),
    });
    expect(response.status).toBe(422);
    expect(executed).toEqual([]);
  });

  it("rejects oversized JSON before the anonymous workflow handles it", async () => {
    const { baseUrl } = await startService({ reimbursementWorkflow: stubWorkflow });
    const res = await fetch(`${baseUrl}/reimbursements/converse`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ message: "x".repeat(1024 * 1024 + 1) }),
    });

    expect(res.status).toBe(413);
  });

  function stubConverse() {
    return {
      assistant_message: "ok",
      draft: {} as Record<string, unknown>,
      missing_fields: [],
      ready: false,
    };
  }

  const stubWorkflow = {
    converse: async () => stubConverse(),
    generate: async () => ({ artifacts: [] }),
  } as unknown as NonNullable<
    Parameters<typeof createAdminBotMockService>[0]
  >["reimbursementWorkflow"];

  it("allows converse and generate without any credentials", async () => {
    const { baseUrl } = await startService({ reimbursementWorkflow: stubWorkflow });

    const conversed = await fetch(`${baseUrl}/reimbursements/converse`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ message: "Synthetic request", messages: [], draft: {} }),
    });
    expect(conversed.status).toBe(200);
    const { draft } = (await conversed.json()) as { draft: Record<string, unknown> };
    const generated = await fetch(`${baseUrl}/reimbursements/generate`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ draft }),
    });
    expect(generated.status).toBe(200);
  });

  it("still rejects every other route without credentials", async () => {
    const { baseUrl } = await startService({ reimbursementWorkflow: stubWorkflow });

    for (const [method, route] of [
      ["GET", "/audit"],
      ["GET", "/sensitive-info"],
      ["GET", "/settings"],
      ["GET", "/lab/members"],
      ["GET", "/proposals/pending"],
      ["GET", "/admin/queue-counts"],
      ["POST", "/proposals"],
      ["POST", "/automation/email/run"],
    ] as const) {
      const res = await fetch(`${baseUrl}${route}`, {
        method,
        headers: jsonHeaders(),
        ...(method === "POST" ? { body: "{}" } : {}),
      });
      expect(`${route}:${res.status}`).toBe(`${route}:401`);
    }
  });

  // GET must not become an anonymous door onto the same paths.
  it("rejects anonymous non-POST requests to reimbursement routes", async () => {
    const { baseUrl } = await startService({ reimbursementWorkflow: stubWorkflow });

    const res = await fetch(`${baseUrl}/reimbursements/converse`, { method: "GET" });
    expect(res.status).toBe(401);
  });

  it("rate limits anonymous callers and records both outcomes in the audit trail", async () => {
    const { baseUrl } = await startService({ reimbursementWorkflow: stubWorkflow });

    const statuses: number[] = [];
    for (let attempt = 0; attempt < 62; attempt += 1) {
      const res = await fetch(`${baseUrl}/reimbursements/converse`, {
        method: "POST",
        headers: jsonHeaders(),
        body: JSON.stringify({ message: "Synthetic request", messages: [] }),
      });
      statuses.push(res.status);
    }
    expect(statuses.filter((status) => status === 200)).toHaveLength(60);
    expect(statuses.filter((status) => status === 429)).toHaveLength(2);

    const events = mockFor(baseUrl).service.listAuditEvents();
    const anonymous = events.filter((event) => event.type === "reimbursement.anonymous_use");
    expect(anonymous).toHaveLength(62);
    expect(anonymous.every((event) => event.actor === "anonymous")).toBe(true);
    expect(anonymous.every((event) => typeof event.details?.ip === "string")).toBe(true);
    expect(anonymous.filter((event) => event.details?.outcome === "rate_limited")).toHaveLength(2);
  });
});

// The Calendar tab is admin-only and its buttons send for real, so the routes below are the whole
// safety boundary: who may reach them, and what lands in the ledger when they do.
// A refused origin is otherwise invisible: the service answers normally and the browser discards
// the response, so the page can only report that it reached nothing.
describe("cross-origin refusals", () => {
  it("answers an allowed origin with the header, and a refused one without", async () => {
    const { baseUrl } = await startService({
      allowedOrigins: ["https://admin.safe.eu"],
    });

    const allowed = await fetch(`${baseUrl}/adminbot`, {
      headers: { Origin: "https://admin.safe.eu" },
    });
    expect(allowed.headers.get("access-control-allow-origin")).toBe("https://admin.safe.eu");

    // A different scheme, host or port is a different origin — the usual cause of this failure.
    for (const origin of [
      "http://admin.safe.eu",
      "https://www.admin.safe.eu",
      "https://admin.safe.eu:8443",
    ]) {
      const refused = await fetch(`${baseUrl}/adminbot`, { headers: { Origin: origin } });
      expect(refused.headers.get("access-control-allow-origin"), origin).toBeNull();
    }
  });

  it("lets the browser remember the preflight answer instead of asking before every request", async () => {
    const { baseUrl } = await startService({
      allowedOrigins: ["https://admin.safe.eu"],
    });

    const preflight = await fetch(`${baseUrl}/my/projects`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://admin.safe.eu",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "authorization",
      },
    });
    expect(preflight.status).toBe(204);
    expect(Number(preflight.headers.get("access-control-max-age"))).toBeGreaterThanOrEqual(7200);

    const refused = await fetch(`${baseUrl}/my/projects`, {
      method: "OPTIONS",
      headers: { Origin: "https://elsewhere.example", "Access-Control-Request-Method": "GET" },
    });
    expect(refused.headers.get("access-control-max-age")).toBeNull();
  });

  it("names the refused origin and the configured list in the log", async () => {
    const warnings: string[] = [];
    const warn = console.warn;
    console.warn = (...args: unknown[]) => warnings.push(args.join(" "));
    try {
      const { baseUrl } = await startService({ allowedOrigins: ["https://admin.safe.eu"] });
      await fetch(`${baseUrl}/adminbot`, { headers: { Origin: "http://admin.safe.eu" } });
      await fetch(`${baseUrl}/adminbot`, { headers: { Origin: "http://admin.safe.eu" } });
    } finally {
      console.warn = warn;
    }
    const refusals = warnings.filter((line) => line.includes("refused cross-origin request"));
    // Once per origin, not once per request.
    expect(refusals).toHaveLength(1);
    expect(refusals[0]).toContain("http://admin.safe.eu");
    expect(refusals[0]).toContain("https://admin.safe.eu");
  });

  it("rejects a disallowed-origin mutation before dispatch", async () => {
    const { baseUrl, mock } = await startService({
      allowedOrigins: ["https://admin.safe.eu"],
    });
    const before = mock.service.listPending();
    if (!before.ok) {
      throw new Error("failed to read pending proposals");
    }

    const refused = await fetch(`${baseUrl}/proposals`, {
      method: "POST",
      headers: serviceHeaders({
        Origin: "https://attacker.example",
        "Content-Type": "application/json",
      }),
      body: JSON.stringify({ type: "email.send", summary: "must not be created" }),
    });

    expect(refused.status).toBe(403);
    const after = mock.service.listPending();
    expect(after.ok && after.payload.proposals).toHaveLength(before.payload.proposals.length);
  });
});

describe("the calendar routes", () => {
  async function adminSession(baseUrl: string): Promise<Record<string, string>> {
    await seedMember(baseUrl, "boss", {
      name: "Boss",
      email: "boss@cs.toronto.edu",
      privilege_level: "admin",
    });
    await approveClaim(baseUrl, "boss", "boss@cs.toronto.edu");
    const token = await loginToken(baseUrl, "boss@cs.toronto.edu");
    return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  }

  async function memberSession(baseUrl: string): Promise<Record<string, string>> {
    await seedMember(baseUrl, "plain", {
      name: "Plain",
      email: "plain@cs.toronto.edu",
      privilege_level: "member",
    });
    await approveClaim(baseUrl, "plain", "plain@cs.toronto.edu");
    const token = await loginToken(baseUrl, "plain@cs.toronto.edu");
    return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  }

  // The board is a public tab, so "who may see what" is the whole point of these.
  it("shows an anonymous visitor approved opportunities and nothing else", async () => {
    const { baseUrl } = await startService();
    const member = await memberSession(baseUrl);
    const admin = await adminSession(baseUrl);

    const submitted = await fetch(`${baseUrl}/opportunities`, {
      method: "POST",
      headers: member,
      body: JSON.stringify({ name: "Pending program", category: "phd" }),
    });
    expect(submitted.status).toBe(201);
    const { opportunity } = (await submitted.json()) as { opportunity: { id: string } };

    // Nothing is approved yet, so the public read is empty even though a row exists.
    await expect((await fetch(`${baseUrl}/opportunities`)).json()).resolves.toMatchObject({
      opportunities: [],
    });

    // The submitter still sees their own pending entry, so the tab does not look like it ate it.
    await expect(
      (await fetch(`${baseUrl}/opportunities`, { headers: member })).json(),
    ).resolves.toMatchObject({ opportunities: [{ id: opportunity.id, status: "pending" }] });

    expect(
      (
        await fetch(`${baseUrl}/opportunities/${opportunity.id}/approve`, {
          method: "POST",
          headers: admin,
        })
      ).status,
    ).toBe(200);

    const board = (await (await fetch(`${baseUrl}/opportunities`)).json()) as {
      opportunities: Array<Record<string, unknown>>;
    };
    expect(board).toMatchObject({
      opportunities: [{ id: opportunity.id, status: "approved", submitted_by_name: "Plain" }],
    });
    // The board names the submitter; the review trail stays on the service.
    for (const field of ["submitted_by_member_id", "decided_by", "decided_at", "created_at"]) {
      expect(board.opportunities[0]).not.toHaveProperty(field);
    }
  });

  it("refuses an anonymous write and a non-admin decision", async () => {
    const { baseUrl } = await startService();
    const member = await memberSession(baseUrl);

    const anonymous = await fetch(`${baseUrl}/opportunities`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "Drive-by", category: "phd" }),
    });
    expect(anonymous.status).toBe(401);

    const submitted = await fetch(`${baseUrl}/opportunities`, {
      method: "POST",
      headers: member,
      body: JSON.stringify({ name: "Mine", category: "phd" }),
    });
    const { opportunity } = (await submitted.json()) as { opportunity: { id: string } };

    // A member cannot wave their own suggestion onto the public board.
    const selfApprove = await fetch(`${baseUrl}/opportunities/${opportunity.id}/approve`, {
      method: "POST",
      headers: member,
    });
    expect(selfApprove.status).toBe(403);
  });

  it("lets a member edit and withdraw their own entry only while it is pending", async () => {
    const { baseUrl } = await startService();
    const member = await memberSession(baseUrl);
    const admin = await adminSession(baseUrl);

    const submitted = await fetch(`${baseUrl}/opportunities`, {
      method: "POST",
      headers: member,
      body: JSON.stringify({ name: "Typo", category: "phd" }),
    });
    const { opportunity } = (await submitted.json()) as { opportunity: { id: string } };

    const edited = await fetch(`${baseUrl}/opportunities/${opportunity.id}`, {
      method: "PUT",
      headers: member,
      body: JSON.stringify({ name: "Fixed", category: "internship" }),
    });
    expect(edited.status).toBe(200);
    await expect(edited.json()).resolves.toMatchObject({
      opportunity: { name: "Fixed", category: "internship" },
    });

    await fetch(`${baseUrl}/opportunities/${opportunity.id}/approve`, {
      method: "POST",
      headers: admin,
    });

    // Once it is on the board, changing the text under the decision is the lab's call.
    const afterDecision = await fetch(`${baseUrl}/opportunities/${opportunity.id}`, {
      method: "PUT",
      headers: member,
      body: JSON.stringify({ name: "Sneaky rewrite", category: "phd" }),
    });
    expect(afterDecision.status).toBe(409);

    const removed = await fetch(`${baseUrl}/opportunities/${opportunity.id}`, {
      method: "DELETE",
      headers: admin,
    });
    expect(removed.status).toBe(200);
    await expect((await fetch(`${baseUrl}/opportunities`)).json()).resolves.toMatchObject({
      opportunities: [],
    });
  });

  it("rejects a submission the contract will not accept", async () => {
    const { baseUrl } = await startService();
    const member = await memberSession(baseUrl);

    for (const body of [
      { name: "", category: "phd" },
      { name: "No category", category: "not_a_category" },
      { name: "Bad date", category: "phd", deadline_aoe: "2026-13-45 00:00:00" },
      { name: "Bad link", category: "phd", link: "javascript:alert(1)" },
    ]) {
      const response = await fetch(`${baseUrl}/opportunities`, {
        method: "POST",
        headers: member,
        body: JSON.stringify(body),
      });
      expect(response.status).toBe(400);
    }
  });

  it("names the calendar it read alongside the events", async () => {
    const { baseUrl } = await startService({
      calendarEventsReader: async () => [
        { id: "evt-1", summary: "Lab retreat", start: "2026-09-01T13:00:00-04:00" },
      ],
    });
    const headers = await adminSession(baseUrl);

    const response = await fetch(`${baseUrl}/calendar/events`, { headers });
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({
      events: [{ id: "evt-1", summary: "Lab retreat" }],
      calendar: { id: "jinesis.lab@gmail.com", timezone: "America/Toronto" },
    });
  });

  it("keeps a calendar read between page loads and reads again after a calendar write", async () => {
    let reads = 0;
    const { baseUrl } = await startService({
      calendarEventsReader: async () => {
        reads += 1;
        return [{ id: `evt-${reads}`, summary: "Lab retreat", start: "2026-09-01T13:00:00-04:00" }];
      },
      executor: { execute: async () => ({ handled: true }) },
    });
    const headers = await adminSession(baseUrl);
    const firstEventId = async () =>
      ((await (await fetch(`${baseUrl}/calendar/events`, { headers })).json()) as {
        events: Array<{ id: string }>;
      }).events[0]?.id;

    expect(await firstEventId()).toBe("evt-1");
    expect(await firstEventId()).toBe("evt-1");
    expect(reads).toBe(1);

    const created = await fetch(`${baseUrl}/calendar/events`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        summary: "Reading group lunch",
        start: "2026-08-18T13:00",
        end: "2026-08-18T14:00",
      }),
    });
    expect(created.status).toBe(200);
    expect(await firstEventId()).toBe("evt-2");
  });

  // Every calendar route, listed once and reused by the three refusal tests below, so a route added
  // later is either added here or visibly missing from all three.
  function calendarRoutes(headers: Record<string, string>): Array<[string, RequestInit]> {
    return [
      ["/calendar/events", { headers }],
      ["/calendar/event-draft", { method: "POST", headers, body: JSON.stringify({ prompt: "x" }) }],
      [
        "/calendar/events",
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            summary: "x",
            start: "2026-09-01T13:00",
            end: "2026-09-01T14:00",
          }),
        },
      ],
      [
        "/calendar/events/evt-1",
        {
          method: "POST",
          headers,
          body: JSON.stringify({
            summary: "x",
            start: "2026-09-01T13:00",
            end: "2026-09-01T14:00",
          }),
        },
      ],
      [
        "/calendar/events/evt-1/invite",
        { method: "POST", headers, body: JSON.stringify({ attendees: ["a@b.com"] }) },
      ],
    ];
  }

  // A visitor never gets as far as the privilege check: the anonymous boundary refuses anything
  // outside ANONYMOUS_ROUTES, and no calendar route is on that list.
  it("keeps a signed-out visitor out of every calendar route", async () => {
    const { baseUrl } = await startService({ calendarEventsReader: async () => [] });

    for (const [route, init] of calendarRoutes({ "Content-Type": "application/json" })) {
      const response = await fetch(`${baseUrl}${route}`, init);
      expect(response.status, route).toBe(401);
    }
  });

  // The shared service principal drives every agent tool call regardless of who is chatting, so
  // treating it as admin here would let any member send calendar mail by asking the bot to.
  it("keeps the service principal out of every calendar route", async () => {
    const { baseUrl } = await startService({ calendarEventsReader: async () => [] });

    for (const [route, init] of calendarRoutes(
      serviceHeaders({ "Content-Type": "application/json" }),
    )) {
      const response = await fetch(`${baseUrl}${route}`, init);
      expect(response.status, route).toBe(403);
    }
  });

  it("keeps a plain member out of every calendar route", async () => {
    const { baseUrl } = await startService({ calendarEventsReader: async () => [] });
    const headers = await memberSession(baseUrl);

    for (const [route, init] of calendarRoutes(headers)) {
      const response = await fetch(`${baseUrl}${route}`, init);
      expect(response.status, route).toBe(403);
    }
  });

  // One click, but the full ledger: the action is filed, the admin who clicked is recorded as its
  // approver, and the execution is the same path every other action takes.
  it("files, approves and executes a created event in one call", async () => {
    const executed: Array<{ type: string; payload: unknown }> = [];
    const { baseUrl, mock } = await startService({
      executor: {
        execute: async (proposal) => {
          executed.push({ type: proposal.type, payload: proposal.proposed_payload });
          return { handled: true };
        },
      },
    });
    const headers = await adminSession(baseUrl);

    const response = await fetch(`${baseUrl}/calendar/events`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        summary: "Reading group lunch",
        start: "2026-08-18T13:00",
        end: "2026-08-18T14:00",
        location: "DCS lounge",
      }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { action_id: string; status: string };
    expect(body.status).toBe("executed");

    // No attendees, so it is a hold rather than something that mails anyone.
    expect(executed).toHaveLength(1);
    expect(executed[0]?.type).toBe("calendar.create_tentative_hold");
    expect(executed[0]?.payload).toMatchObject({
      calendar_id: "jinesis.lab@gmail.com",
      summary: "Reading group lunch",
      // Resolved to an instant: the wall-clock time the draft carries is not RFC3339, and Google
      // answers `400 badRequest` for it. 13:00 Toronto in August is 17:00Z.
      from: "2026-08-18T17:00:00.000Z",
      to: "2026-08-18T18:00:00.000Z",
      timezone: "America/Toronto",
    });

    const stored = mock.service.getProposal(body.action_id);
    expect(stored?.status).toBe("executed");
    expect(stored?.approvals?.[0]).toMatchObject({ approver_role: "admin", approver_id: "boss" });
  });

  it("invites without touching anything else about the event", async () => {
    const executed: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const { baseUrl } = await startService({
      executor: {
        execute: async (proposal) => {
          executed.push({
            type: proposal.type,
            payload: proposal.proposed_payload as Record<string, unknown>,
          });
          return { handled: true };
        },
      },
    });
    const headers = await adminSession(baseUrl);

    const response = await fetch(`${baseUrl}/calendar/events/evt-9/invite`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        attendees: ["ada@cs.toronto.edu"],
        summary: "Lab retreat",
        rationale: "writing for NeurIPS 2026",
      }),
    });
    expect(response.status).toBe(200);
    expect(executed[0]?.type).toBe("calendar.add_attendees");
    expect(executed[0]?.payload).toMatchObject({
      event_id: "evt-9",
      attendees: ["ada@cs.toronto.edu"],
    });
    // An invite that carried a title or a time could rewrite the event as a side effect.
    expect(executed[0]?.payload.summary).toBeUndefined();
    expect(executed[0]?.payload.from).toBeUndefined();
  });

  // An exclusive send: the tab's filters are the whole guest list, so the same call adds the people
  // who match and takes off the roster members who no longer do.
  it("adds and removes in one call, as two typed actions", async () => {
    const executed: Array<{ type: string; payload: Record<string, unknown> }> = [];
    const { baseUrl } = await startService({
      executor: {
        execute: async (proposal) => {
          executed.push({
            type: proposal.type,
            payload: proposal.proposed_payload as Record<string, unknown>,
          });
          return { handled: true };
        },
      },
    });
    const headers = await adminSession(baseUrl);

    const response = await fetch(`${baseUrl}/calendar/events/evt-9/invite`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        attendees: ["new@cs.toronto.edu"],
        remove: ["gone@cs.toronto.edu"],
        remaining_attendees: ["stays@cs.toronto.edu", "new@cs.toronto.edu"],
        summary: "Lab retreat",
      }),
    });
    expect(response.status).toBe(200);

    // Added first, so a failure between the two leaves the event over-inclusive rather than short
    // of the people who were supposed to be on it.
    expect(executed.map((entry) => entry.type)).toEqual([
      "calendar.add_attendees",
      "calendar.remove_attendees",
    ]);
    expect(executed[1]?.payload).toMatchObject({
      event_id: "evt-9",
      removed_attendees: ["gone@cs.toronto.edu"],
      remaining_attendees: ["stays@cs.toronto.edu", "new@cs.toronto.edu"],
    });
  });

  it("removes without adding when the filters only narrowed", async () => {
    const executed: string[] = [];
    const { baseUrl } = await startService({
      executor: {
        execute: async (proposal) => {
          executed.push(proposal.type);
          return { handled: true };
        },
      },
    });
    const headers = await adminSession(baseUrl);

    const response = await fetch(`${baseUrl}/calendar/events/evt-9/invite`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        attendees: [],
        remove: ["gone@cs.toronto.edu"],
        remaining_attendees: ["stays@cs.toronto.edu"],
      }),
    });
    expect(response.status).toBe(200);
    expect(executed).toEqual(["calendar.remove_attendees"]);
  });

  // The write behind a removal replaces the guest list rather than subtracting from it, so both of
  // these would quietly uninvite people the caller never meant to touch.
  it("refuses a removal that would clear the event or drop the people it just invited", async () => {
    const executed: string[] = [];
    const { baseUrl } = await startService({
      executor: {
        execute: async (proposal) => {
          executed.push(proposal.type);
          return { handled: true };
        },
      },
    });
    const headers = await adminSession(baseUrl);

    const cleared = await fetch(`${baseUrl}/calendar/events/evt-9/invite`, {
      method: "POST",
      headers,
      body: JSON.stringify({ remove: ["gone@cs.toronto.edu"], remaining_attendees: [] }),
    });
    expect(cleared.status).toBe(422);
    await expect(cleared.json()).resolves.toMatchObject({
      error: { message: expect.stringContaining("refusing to clear") },
    });

    const orphaned = await fetch(`${baseUrl}/calendar/events/evt-9/invite`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        attendees: ["new@cs.toronto.edu"],
        remove: ["gone@cs.toronto.edu"],
        // Predates the add, so executing this would take the new invitee straight back off.
        remaining_attendees: ["stays@cs.toronto.edu"],
      }),
    });
    expect(orphaned.status).toBe(422);
    await expect(orphaned.json()).resolves.toMatchObject({
      error: { message: expect.stringContaining("new@cs.toronto.edu") },
    });

    // Neither refusal reached Google.
    expect(executed).toEqual([]);
  });

  // Every calendar write failed with `Google API error (400 badRequest)` because the wall-clock
  // time went to Google unresolved. An already-absolute time must still pass through untouched.
  it("passes an already-absolute time through unchanged", async () => {
    const executed: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startService({
      executor: {
        execute: async (proposal) => {
          executed.push(proposal.proposed_payload as Record<string, unknown>);
          return { handled: true };
        },
      },
    });
    const headers = await adminSession(baseUrl);

    await fetch(`${baseUrl}/calendar/events`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        summary: "Already absolute",
        start: "2026-08-18T13:00:00-04:00",
        end: "2026-08-18T14:00:00-04:00",
      }),
    });
    expect(executed[0]?.from).toBe("2026-08-18T13:00:00-04:00");
  });

  it.each([
    ["create", "/calendar/events"],
    ["update", "/calendar/events/evt-9"],
  ])("canonicalizes an AoE display label on calendar %s", async (_operation, route) => {
    const executed: Array<Record<string, unknown>> = [];
    const { baseUrl } = await startService({
      executor: {
        execute: async (proposal) => {
          executed.push(proposal.proposed_payload as Record<string, unknown>);
          return { handled: true };
        },
      },
    });
    const headers = await adminSession(baseUrl);

    const response = await fetch(`${baseUrl}${route}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        summary: "AoE deadline check-in",
        start: "2026-09-01T13:00",
        end: "2026-09-01T14:00",
        timezone: "Anywhere on Earth (AoE, UTC−12)",
      }),
    });

    expect(response.status).toBe(200);
    expect(executed[0]).toMatchObject({
      from: "2026-09-02T01:00:00.000Z",
      to: "2026-09-02T02:00:00.000Z",
      timezone: "Etc/GMT+12",
    });
  });

  it.each([
    ["create", "/calendar/events"],
    ["update", "/calendar/events/evt-9"],
  ])("rejects an invalid timezone cleanly on calendar %s", async (_operation, route) => {
    const { baseUrl } = await startService();
    const headers = await adminSession(baseUrl);

    const response = await fetch(`${baseUrl}${route}`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        summary: "Bad zone",
        start: "2026-09-01T13:00",
        end: "2026-09-01T14:00",
        timezone: "Toronto-ish",
      }),
    });

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({
      error: { message: expect.stringContaining("IANA") },
    });
  });

  it("refuses a start it cannot read rather than sending it to Google", async () => {
    const { baseUrl } = await startService();
    const headers = await adminSession(baseUrl);

    const response = await fetch(`${baseUrl}/calendar/events`, {
      method: "POST",
      headers,
      body: JSON.stringify({ summary: "Vague", start: "next Tuesday", end: "2026-08-18T14:00" }),
    });
    expect(response.status).toBe(400);
  });

  it("refuses an invite that names nobody, and an event with no times", async () => {
    const { baseUrl } = await startService();
    const headers = await adminSession(baseUrl);

    const noAttendees = await fetch(`${baseUrl}/calendar/events/evt-9/invite`, {
      method: "POST",
      headers,
      body: JSON.stringify({ attendees: [] }),
    });
    expect(noAttendees.status).toBe(400);

    // Neither half named is still nothing to do; a removal alone is a real send (tested above).
    const neither = await fetch(`${baseUrl}/calendar/events/evt-9/invite`, {
      method: "POST",
      headers,
      body: JSON.stringify({ attendees: [], remove: [] }),
    });
    expect(neither.status).toBe(400);

    const noTimes = await fetch(`${baseUrl}/calendar/events`, {
      method: "POST",
      headers,
      body: JSON.stringify({ summary: "Untimed" }),
    });
    expect(noTimes.status).toBe(400);
  });

  // A connector that cannot reach Google must not be reported as a send that happened.
  it("reports an execution failure rather than claiming success", async () => {
    const { baseUrl } = await startService({
      executor: { execute: async () => ({ handled: false }) },
    });
    const headers = await adminSession(baseUrl);

    const response = await fetch(`${baseUrl}/calendar/events`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        summary: "Reading group lunch",
        start: "2026-08-18T13:00",
        end: "2026-08-18T14:00",
      }),
    });
    expect(response.status).toBe(501);
  });
});

describe("the meetings routes", () => {
  async function memberToken(
    baseUrl: string,
    id: string,
    name: string,
    privilege: "member" | "admin" = "member",
  ): Promise<string> {
    seedMember(baseUrl, id, { name, email: `${id}@cs.toronto.edu`, privilege_level: privilege });
    await approveClaim(baseUrl, id, `${id}@cs.toronto.edu`);
    return await loginToken(baseUrl, `${id}@cs.toronto.edu`);
  }

  function fileMeeting(baseUrl: string, extra: Record<string, unknown> = {}) {
    const result = mockFor(baseUrl).service.upsertMeeting({
      id: "zoom-812-2026-08-12",
      topic: "Weekly Lab Meeting",
      started_at: "2026-08-12T14:00:00.000Z",
      recording: { share_url: "https://us02web.zoom.us/rec/share/tok", passcode: "k7$Rm2pQ" },
      source: "zoom_email",
      ...extra,
    });
    if (!result.ok) {
      throw new Error(`failed to file meeting: ${result.error.message}`);
    }
    return result.payload;
  }

  it("gives an admin a headcount on the list and the full roster on the meeting read", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "root", "Root Admin", "admin");
    await memberToken(baseUrl, "ada", "Ada Attendee");
    fileMeeting(baseUrl, {
      attendees: [
        {
          member_id: "ada",
          display_name: "Ada Attendee",
          source: "participant_report",
          present: true,
        },
        { display_name: "Guest iPhone", source: "participant_report", present: true },
      ],
    });

    const res = await fetch(`${baseUrl}/meetings`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { meetings: Array<Record<string, unknown>> };
    expect(body.meetings[0]?.attendees).toBeUndefined();
    expect(body.meetings[0]?.attendee_count).toBe(2);

    const detail = await fetch(`${baseUrl}/meetings/zoom-812-2026-08-12`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(detail.status).toBe(200);
    const meeting = (await detail.json()) as Record<string, unknown>;
    expect(meeting.attendees).toHaveLength(2);
    expect(meeting.attendee_count).toBeUndefined();
  });

  // Who sat in a lab meeting is personal data about everyone else in it. A member gets the
  // recording, their own line and a headcount -- never the list of names.
  it("gives a member their own attendance and a headcount, not the roster", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "ada", "Ada Attendee");
    seedMember(baseUrl, "bo", { name: "Bo Other", email: "bo@cs.toronto.edu" });
    fileMeeting(baseUrl, {
      attendees: [
        {
          member_id: "ada",
          display_name: "Ada Attendee",
          source: "participant_report",
          present: true,
        },
        { member_id: "bo", display_name: "Bo Other", source: "participant_report", present: true },
      ],
    });

    const res = await fetch(`${baseUrl}/meetings`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      meetings: Array<{ attendees: Array<{ member_id?: string }>; attendee_count: number }>;
    };
    expect(body.meetings[0]?.attendees).toEqual([
      {
        member_id: "ada",
        display_name: "Ada Attendee",
        source: "participant_report",
        present: true,
      },
    ]);
    expect(body.meetings[0]?.attendee_count).toBe(2);
  });

  it("pages recordings without repeating or skipping rows when a newer one arrives", async () => {
    const { baseUrl } = await startService();
    const adminToken = await memberToken(baseUrl, "root", "Root Admin", "admin");
    const memberTokenValue = await memberToken(baseUrl, "ada", "Ada Attendee");
    const attendees = [
      { member_id: "ada", display_name: "Ada Attendee", source: "manual", present: true },
      { member_id: "bo", display_name: "Bo Other", source: "manual", present: true },
    ];
    fileMeeting(baseUrl, {
      id: "older-a",
      started_at: "2026-08-10T14:00:00Z",
      duration_minutes: 30,
      attendees,
    });
    fileMeeting(baseUrl, {
      id: "older-b",
      started_at: "2026-08-10T14:00:00Z",
      duration_minutes: 30,
      attendees,
    });
    fileMeeting(baseUrl, {
      id: "short",
      started_at: "2026-08-11T14:00:00Z",
      duration_minutes: 2,
    });
    fileMeeting(baseUrl, {
      id: "newest",
      started_at: "2026-08-12T14:00:00Z",
      duration_minutes: 30,
      attendees,
    });
    const headers = { Authorization: `Bearer ${memberTokenValue}` };
    const first = await fetch(`${baseUrl}/meetings?limit=2`, { headers });
    expect(first.status).toBe(200);
    const page1 = (await first.json()) as {
      meetings: Array<{
        id: string;
        attendees: Array<{ member_id?: string }>;
        attendee_count: number;
      }>;
      next_cursor: { started_at: string; id: string };
    };
    expect(page1.meetings.map((meeting) => meeting.id)).toEqual(["newest", "older-b"]);
    expect(page1.meetings[0]?.attendees).toEqual([
      { member_id: "ada", display_name: "Ada Attendee", source: "manual", present: true },
    ]);
    expect(page1.meetings[0]?.attendee_count).toBe(2);
    fileMeeting(baseUrl, {
      id: "arrived-later",
      started_at: "2026-08-13T14:00:00Z",
      duration_minutes: 30,
    });
    const cursor = new URLSearchParams({
      limit: "2",
      before_started_at: page1.next_cursor.started_at,
      before_id: page1.next_cursor.id,
    });
    const second = await fetch(`${baseUrl}/meetings?${cursor}`, { headers });
    const page2 = (await second.json()) as {
      meetings: Array<{ id: string }>;
      next_cursor?: unknown;
    };
    expect(page2.meetings.map((meeting) => meeting.id)).toEqual(["older-a"]);
    expect(page2.next_cursor).toBeUndefined();

    const admin = await fetch(`${baseUrl}/meetings?limit=2`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const adminPage = (await admin.json()) as {
      meetings: Array<{ attendees?: unknown[]; attendee_count?: number }>;
    };
    // The roster is read per meeting (GET /meetings/:id); a row carries the headcount.
    expect(adminPage.meetings[0]?.attendees).toBeUndefined();
    expect(adminPage.meetings[1]?.attendees).toBeUndefined();
    expect(adminPage.meetings[1]?.attendee_count).toBe(2);
    // No `limit` is the default page of ten, which holds all four here.
    const unpaged = await fetch(`${baseUrl}/meetings`, { headers });
    const firstPage = (await unpaged.json()) as { meetings: unknown[]; next_cursor?: unknown };
    expect(firstPage.meetings).toHaveLength(4);
    expect(firstPage.next_cursor).toBeUndefined();
  });

  it("keeps historical recordings with invalid or blank dates reachable across pages", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "ada", "Ada Attendee");
    const dated = fileMeeting(baseUrl, { id: "dated", duration_minutes: 30 });
    const store = mockFor(baseUrl).store;
    for (const [id, started_at] of [
      ["z-invalid", "not-a-date"],
      ["y-blank", ""],
      ["x-invalid", "malformed"],
    ]) {
      store.saveMeeting({ ...dated, id, started_at });
    }

    const seen: string[] = [];
    let cursor: { started_at: string; id: string } | undefined;
    for (let pageNumber = 0; pageNumber < 5; pageNumber++) {
      const query = new URLSearchParams({ limit: "1" });
      if (cursor) {
        query.set("before_started_at", cursor.started_at);
        query.set("before_id", cursor.id);
      }
      const response = await fetch(`${baseUrl}/meetings?${query}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(response.status).toBe(200);
      const page = (await response.json()) as {
        meetings: Array<{ id: string }>;
        next_cursor?: { started_at: string; id: string };
      };
      seen.push(...page.meetings.map((meeting) => meeting.id));
      cursor = page.next_cursor;
      if (!cursor) {
        break;
      }
    }
    expect(seen).toEqual(["dated", "z-invalid", "y-blank", "x-invalid"]);
    expect(cursor).toBeUndefined();
  });

  it("rejects malformed recording page requests", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "ada", "Ada Attendee");
    for (const query of [
      "limit=0",
      "limit=51",
      "before_id=x",
      "limit=2&before_id=x",
      "limit=2&before_started_at=bad",
      `limit=2&before_started_at=${"x".repeat(101)}&before_id=x`,
    ]) {
      const response = await fetch(`${baseUrl}/meetings?${query}`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(response.status).toBe(400);
    }
  });

  it("refuses an anonymous read", async () => {
    const { baseUrl } = await startService();
    fileMeeting(baseUrl);
    expect((await fetch(`${baseUrl}/meetings`)).status).toBe(401);
  });

  it("refuses a plain member correcting the roster", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "ada", "Ada Attendee");
    fileMeeting(baseUrl);

    const res = await fetch(`${baseUrl}/meetings/zoom-812-2026-08-12/attendance`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        attendees: [{ member_id: "ada", display_name: "Ada", source: "manual", present: true }],
      }),
    });
    expect(res.status).toBe(403);
  });

  // The correction has to outrank the import, or the next transcript pass silently undoes it.
  it("lets an admin correct the roster and stamps the correction as manual", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "root", "Root Admin", "admin");
    seedMember(baseUrl, "ada", { name: "Ada Attendee", email: "ada@cs.toronto.edu" });
    fileMeeting(baseUrl, {
      attendees: [
        { member_id: "ada", display_name: "Ada Attendee", source: "transcript", present: false },
      ],
    });

    const res = await fetch(`${baseUrl}/meetings/zoom-812-2026-08-12/attendance`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      // Sent as "participant_report" to prove the service overrides it: a human clicking a tick box
      // is a manual correction whatever the payload claims.
      body: JSON.stringify({
        attendees: [
          {
            member_id: "ada",
            display_name: "Ada Attendee",
            source: "participant_report",
            present: true,
          },
        ],
      }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      attendees: [{ member_id: "ada", source: "manual", present: true }],
    });
  });

  // A test call and a two-minute room check both produce a cloud recording. The tab is a catch-up
  // surface; three-quarters of it being noise is what makes people stop opening it.
  it("hides a meeting shorter than the configured floor", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "root", "Root Admin", "admin");
    fileMeeting(baseUrl, { id: "short", topic: "Room check", duration_minutes: 4 });
    fileMeeting(baseUrl, { id: "real", topic: "Weekly Lab Meeting", duration_minutes: 58 });

    const res = await fetch(`${baseUrl}/meetings`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await res.json()) as { meetings: Array<{ id: string }> };
    expect(body.meetings.map((meeting) => meeting.id)).toEqual(["real"]);
  });

  // Hiding these would hide every meeting between the notice arriving and a transcript landing --
  // which is exactly the window in which someone goes looking for the recording.
  it("shows a meeting whose length nothing has reported yet", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "ada", "Ada Attendee");
    fileMeeting(baseUrl, { id: "unknown-length" });

    const res = await fetch(`${baseUrl}/meetings`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await res.json()) as { meetings: Array<{ id: string }> };
    expect(body.meetings.map((meeting) => meeting.id)).toEqual(["unknown-length"]);
  });

  it("lets an admin lower the floor without a deploy", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "root", "Root Admin", "admin");
    fileMeeting(baseUrl, { id: "short", topic: "Room check", duration_minutes: 4 });

    const settings = await fetch(`${baseUrl}/settings`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ meeting_minimum_minutes: 0 }),
    });
    expect(settings.status).toBe(200);

    const res = await fetch(`${baseUrl}/meetings`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await res.json()) as { meetings: Array<{ id: string }> };
    expect(body.meetings.map((meeting) => meeting.id)).toEqual(["short"]);
  });

  it("refuses a negative floor", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "root", "Root Admin", "admin");
    const res = await fetch(`${baseUrl}/settings`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ meeting_minimum_minutes: -5 }),
    });
    expect(res.status).toBe(400);
  });

  it("lets an admin file a meeting by hand when no notice ever arrived", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "root", "Root Admin", "admin");

    const res = await fetch(`${baseUrl}/meetings`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "manual-1",
        topic: "Reading Group",
        started_at: "2026-08-14T15:00:00.000Z",
        recording: { share_url: "https://us02web.zoom.us/rec/share/other" },
      }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ id: "manual-1", source: "manual" });
  });

  it("refuses a record with no recording to open", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "root", "Root Admin", "admin");

    const res = await fetch(`${baseUrl}/meetings`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "empty",
        topic: "Nothing",
        started_at: "2026-08-14T15:00:00.000Z",
      }),
    });
    expect(res.status).toBe(400);
  });
});

describe("the member location timeline", () => {
  async function memberToken(
    baseUrl: string,
    id: string,
    name: string,
    privilege: "member" | "admin" | "maintainer" = "member",
    profile: Record<string, unknown> = {},
  ): Promise<string> {
    seedMember(baseUrl, id, {
      name,
      email: `${id}@cs.toronto.edu`,
      privilege_level: privilege,
      ...profile,
    });
    await approveClaim(baseUrl, id, `${id}@cs.toronto.edu`);
    return await loginToken(baseUrl, `${id}@cs.toronto.edu`);
  }

  // Writes straight to the store rather than through the service: the drift rule is about days
  // elapsed, and a test that waited three days for it would not be a test.
  function observeLogin(baseUrl: string, memberId: string, country: string, observedAt: string) {
    mockFor(baseUrl).store.appendMemberLocation({
      id: `loc-${memberId}-${observedAt}`,
      member_id: memberId,
      observed_at: observedAt,
      source: "login_ip",
      raw: country,
      country,
    });
  }

  it("records a profile edit as a self-reported observation", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "ada", "Ada Attendee", "member", {
      location: "Toronto",
    });

    const res = await fetch(`${baseUrl}/lab/members/ada/locations`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { locations: Array<{ source: string; country?: string }> };
    expect(body.locations[0]).toMatchObject({ source: "self_reported", country: "Canada" });
  });

  // A movement history is not roster data. It stays with the person and the people who schedule.
  it("refuses one member reading another's timeline, and allows an admin", async () => {
    const { baseUrl } = await startService();
    await memberToken(baseUrl, "ada", "Ada Attendee", "member", { location: "Toronto" });
    const other = await memberToken(baseUrl, "bo", "Bo Other");
    const admin = await memberToken(baseUrl, "root", "Root Admin", "admin");

    expect(
      (
        await fetch(`${baseUrl}/lab/members/ada/locations`, {
          headers: { Authorization: `Bearer ${other}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/lab/members/ada/locations`, {
          headers: { Authorization: `Bearer ${admin}` },
        })
      ).status,
    ).toBe(200);
  });

  // The IP address on the travel-history subject's rows is for her own records only.
  it("shows the member her own IP addresses and hides them from an admin", async () => {
    const { baseUrl } = await startService();
    const own = await memberToken(baseUrl, "ada", "Ada Attendee", "member", {
      location: "Toronto",
    });
    const admin = await memberToken(baseUrl, "root", "Root Admin", "admin");
    mockFor(baseUrl).store.appendMemberLocation({
      id: "loc-ada-ip",
      member_id: "ada",
      observed_at: "2026-08-14T15:00:00.000Z",
      source: "login_ip",
      raw: "Zurich",
      country: "Switzerland",
      ip: "198.51.100.7",
    });
    const read = async (token: string) =>
      (
        (await (
          await fetch(`${baseUrl}/lab/members/ada/locations`, {
            headers: { Authorization: `Bearer ${token}` },
          })
        ).json()) as { locations: Array<{ id: string; ip?: string }> }
      ).locations.find((entry) => entry.id === "loc-ada-ip");

    expect((await read(own))?.ip).toBe("198.51.100.7");
    const seenByAdmin = await read(admin);
    expect(seenByAdmin).toBeDefined();
    expect(seenByAdmin).not.toHaveProperty("ip");

    // "View as" makes the viewer look like her to every self check. The addresses are still not
    // theirs. Only a maintainer may view as somebody.
    const maintainer = await memberToken(baseUrl, "keeper", "Keeper Maintainer", "maintainer");
    const viewing = await fetch(`${baseUrl}/auth/impersonate`, {
      method: "POST",
      headers: jsonHeaders({ Authorization: `Bearer ${maintainer}` }),
      body: JSON.stringify({ member_id: "ada" }),
    });
    expect(viewing.status).toBe(200);
    const seenViaViewAs = await read(
      ((await viewing.json()) as { session_token: string }).session_token,
    );
    expect(seenViaViewAs).toBeDefined();
    expect(seenViaViewAs).not.toHaveProperty("ip");
  });

  it("asks the member about a sustained move, and nobody else", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "ada", "Ada Attendee", "member", {
      location: "Toronto",
    });
    observeLogin(baseUrl, "ada", "Germany", "2026-08-10T09:00:00.000Z");
    observeLogin(baseUrl, "ada", "Germany", new Date().toISOString());

    const res = await fetch(`${baseUrl}/profile/location-prompt`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      drift: { observed_country: "Germany", profile_country: "Canada" },
    });

    expect((await fetch(`${baseUrl}/profile/location-prompt`)).status).toBe(401);
  });

  it("writes the member's answer as a self-report and stops asking", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "ada", "Ada Attendee", "member", {
      location: "Toronto",
    });
    observeLogin(baseUrl, "ada", "Germany", "2026-08-10T09:00:00.000Z");
    observeLogin(baseUrl, "ada", "Germany", new Date().toISOString());

    const answered = await fetch(`${baseUrl}/profile/location-prompt`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ current_city: "Berlin", timezone: "Europe/Berlin" }),
    });
    expect(answered.status).toBe(200);
    await expect(answered.json()).resolves.toMatchObject({
      current_city: "Berlin",
      timezone: "Europe/Berlin",
    });

    const after = await fetch(`${baseUrl}/profile/location-prompt`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    await expect(after.json()).resolves.toMatchObject({ drift: null });
  });

  // "No, still Toronto" has to settle it without editing the profile, or the prompt becomes
  // something people learn to click past.
  it("lets a member dismiss without changing where they say they are", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "ada", "Ada Attendee", "member", {
      location: "Toronto",
    });
    observeLogin(baseUrl, "ada", "Germany", "2026-08-10T09:00:00.000Z");
    observeLogin(baseUrl, "ada", "Germany", new Date().toISOString());

    const dismissed = await fetch(`${baseUrl}/profile/location-prompt`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(dismissed.status).toBe(200);
    const record = (await dismissed.json()) as { location?: string; current_city?: string };
    expect(record.location).toBe("Toronto");
    expect(record.current_city).toBeUndefined();

    const after = await fetch(`${baseUrl}/profile/location-prompt`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    await expect(after.json()).resolves.toMatchObject({ drift: null });
  });

  // Location is fully automatic: there is no check-in question to fetch, answer, snooze or decline,
  // and no picker list for one.
  it("never asks a member where they are", async () => {
    const { baseUrl } = await startService();
    const token = await memberToken(baseUrl, "ada", "Ada Attendee", "member");
    const res = await fetch(`${baseUrl}/profile/location-prompt`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body).toEqual({ drift: null });
    expect(
      (
        await fetch(`${baseUrl}/profile/location-places`, {
          headers: { Authorization: `Bearer ${token}` },
        })
      ).status,
    ).toBe(404);
  });

  it("lists everyone worth re-checking for an admin, and refuses a member", async () => {
    const { baseUrl } = await startService();
    await memberToken(baseUrl, "ada", "Ada Attendee", "member", { location: "Toronto" });
    const member = await memberToken(baseUrl, "bo", "Bo Other");
    const admin = await memberToken(baseUrl, "root", "Root Admin", "admin");
    // Read once before the sign-ins land: the drift list is memoized on the locations table's
    // row version, so the writes below (straight to the store) must still show up.
    const before = await fetch(`${baseUrl}/lab/location-drifts`, {
      headers: { Authorization: `Bearer ${admin}` },
    });
    await expect(before.json()).resolves.toEqual({ drifts: [] });
    // Keep both observations within the rolling 90-day lookup window.
    observeLogin(baseUrl, "ada", "Germany", new Date(Date.now() - 7 * 86_400_000).toISOString());
    observeLogin(baseUrl, "ada", "Germany", new Date().toISOString());

    expect(
      (
        await fetch(`${baseUrl}/lab/location-drifts`, {
          headers: { Authorization: `Bearer ${member}` },
        })
      ).status,
    ).toBe(403);
    const res = await fetch(`${baseUrl}/lab/location-drifts`, {
      headers: { Authorization: `Bearer ${admin}` },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { drifts: Array<{ member_id: string }> };
    expect(body.drifts.map((drift) => drift.member_id)).toEqual(["ada"]);
  });
});

// The escalation queue is the one read that crosses member boundaries, so what it refuses matters
// as much as what it returns.
describe("GET /nudges/escalated", () => {
  it("is admin-only, and stays separate from anybody's own notification stream", async () => {
    const { baseUrl } = await startService();

    const anonymous = await fetch(`${baseUrl}/nudges/escalated`);
    expect(anonymous.status).toBe(401);

    const privileged = await fetch(`${baseUrl}/nudges/escalated`, { headers: serviceHeaders() });
    expect(privileged.status).toBe(200);
    await expect(privileged.json()).resolves.toEqual({ members: [], total: 0 });

    // /notifications is still nobody else's business, service token or not: this route exists
    // because that one deliberately refuses, not as a way around it.
    const stream = await fetch(`${baseUrl}/notifications`, { headers: serviceHeaders() });
    expect(stream.status).toBe(401);
  });
});

describe("viewing the lab as another member", () => {
  // A maintainer (the only role that may view as someone) and a plain member, both with real
  // sessions, which is where every case starts.
  async function twoAccounts(baseUrl: string): Promise<{ adminToken: string }> {
    seedMember(baseUrl, "root", {
      name: "Root",
      email: "root@cs.toronto.edu",
      privilege_level: "maintainer",
    });
    seedMember(baseUrl, "ada", { name: "Ada", email: "ada@cs.toronto.edu" });
    await approveClaim(baseUrl, "root", "root@cs.toronto.edu");
    await approveClaim(baseUrl, "ada", "ada@cs.toronto.edu");
    return { adminToken: await loginToken(baseUrl, "root@cs.toronto.edu") };
  }

  async function viewAs(baseUrl: string, adminToken: string, memberId: string): Promise<string> {
    const res = await fetch(`${baseUrl}/auth/impersonate`, {
      method: "POST",
      headers: jsonHeaders({ Authorization: `Bearer ${adminToken}` }),
      body: JSON.stringify({ member_id: memberId }),
    });
    if (res.status !== 200) {
      throw new Error(`impersonate failed: ${res.status} ${await res.text()}`);
    }
    return ((await res.json()) as { session_token: string }).session_token;
  }

  it("lifts the viewed member's profile-completion lock so their pages load under view-as", async () => {
    const { baseUrl } = await startService();
    seedMember(baseUrl, "root", {
      name: "Root",
      email: "root@cs.toronto.edu",
      privilege_level: "maintainer",
    });
    // A member-tier record with its mandatory profile fields unfilled -- the state that locks a
    // real login to the profile page, and that used to answer every feature read with a 403 when
    // an admin viewed the lab as them.
    seedMember(
      baseUrl,
      "nova",
      { name: "Nova", email: "nova@cs.toronto.edu", privilege_level: "member" },
      false,
    );
    await approveClaim(baseUrl, "root", "root@cs.toronto.edu");
    await approveClaim(baseUrl, "nova", "nova@cs.toronto.edu");
    const adminToken = await loginToken(baseUrl, "root@cs.toronto.edu");
    const novaToken = await loginToken(baseUrl, "nova@cs.toronto.edu");

    // Control: on their own login the lock still holds.
    const direct = await fetch(`${baseUrl}/papers`, {
      headers: { Authorization: `Bearer ${novaToken}` },
    });
    expect(direct.status).toBe(403);
    await expect(direct.json()).resolves.toMatchObject({ error: { code: "profile_incomplete" } });

    // Viewing as them, the admin sees their pages rather than a wall of 403s.
    const viewToken = await viewAs(baseUrl, adminToken, "nova");
    expect(
      (await fetch(`${baseUrl}/papers`, { headers: { Authorization: `Bearer ${viewToken}` } }))
        .status,
    ).toBe(200);
    expect(
      (
        await fetch(`${baseUrl}/lab/members/self`, {
          headers: { Authorization: `Bearer ${viewToken}` },
        })
      ).status,
    ).toBe(200);
  });

  it("serves the member's own session, and says who is really looking", async () => {
    const { baseUrl } = await startService();
    const { adminToken } = await twoAccounts(baseUrl);
    const token = await viewAs(baseUrl, adminToken, "ada");
    const session = await fetch(`${baseUrl}/auth/session`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    await expect(session.json()).resolves.toMatchObject({
      member: { id: "ada" },
      impersonated_by: { id: "root", name: "Root" },
    });
  });

  it("refuses the shared service token, which would turn one secret into the whole roster", async () => {
    const { baseUrl } = await startService();
    await twoAccounts(baseUrl);
    const res = await fetch(`${baseUrl}/auth/impersonate`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ member_id: "ada" }),
    });
    expect(res.status).toBe(401);
  });

  it("refuses a member who is not an admin", async () => {
    const { baseUrl } = await startService();
    await twoAccounts(baseUrl);
    const adaToken = await loginToken(baseUrl, "ada@cs.toronto.edu");
    const res = await fetch(`${baseUrl}/auth/impersonate`, {
      method: "POST",
      headers: jsonHeaders({ Authorization: `Bearer ${adaToken}` }),
      body: JSON.stringify({ member_id: "root" }),
    });
    expect(res.status).toBe(403);
  });

  it("files a profile edit made while viewing under the admin, not the member", async () => {
    const { baseUrl } = await startService();
    const { adminToken } = await twoAccounts(baseUrl);
    const token = await viewAs(baseUrl, adminToken, "ada");
    const saved = await fetch(`${baseUrl}/lab/members/ada`, {
      method: "PUT",
      headers: jsonHeaders({ Authorization: `Bearer ${token}` }),
      body: JSON.stringify({ location: "Vancouver" }),
    });
    expect(saved.status).toBe(200);
    // The write lands on Ada's record -- that is what "as Ada" means.
    const roster = mockFor(baseUrl).service.listLabMembers();
    if (!roster.ok) {
      throw new Error(roster.error.message);
    }
    const stored = roster.payload.members.find((entry) => entry.id === "ada");
    expect(stored?.location).toBe("Vancouver");
    // But the field is stamped as an admin's doing, with the admin named. Stamping it `member`
    // would count as Ada adopting the tool on a day she was not there, which is exactly the
    // number the Profile Overview exists to keep honest.
    expect(stored?.field_provenance?.location).toMatchObject({ source: "admin", actor: "root" });
  });

  it("refuses to change the member's sign-in credentials", async () => {
    const { baseUrl } = await startService();
    const { adminToken } = await twoAccounts(baseUrl);
    const token = await viewAs(baseUrl, adminToken, "ada");
    for (const [pathname, body] of [
      ["/auth/password", { current_password: "correcthorse", new_password: "hunter22222" }],
      ["/auth/email", { new_email: "elsewhere@example.com", current_password: "correcthorse" }],
      ["/lab/members/ada/email", { new_email: "elsewhere@example.com" }],
    ] as const) {
      const res = await fetch(`${baseUrl}${pathname}`, {
        method: "POST",
        headers: jsonHeaders({ Authorization: `Bearer ${token}` }),
        body: JSON.stringify(body),
      });
      // Acting as an account is not taking it over: these are the two routes that would lock the
      // member out of their own.
      expect(res.status).toBe(403);
    }
    // And the password still works, so nothing half-happened.
    expect(await loginToken(baseUrl, "ada@cs.toronto.edu")).toBeTruthy();
  });

  it("ends on request and leaves the admin signed in as themselves", async () => {
    const { baseUrl } = await startService();
    const { adminToken } = await twoAccounts(baseUrl);
    const token = await viewAs(baseUrl, adminToken, "ada");
    const stopped = await fetch(`${baseUrl}/auth/impersonate/stop`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(stopped.status).toBe(200);
    const dead = await fetch(`${baseUrl}/auth/session`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(dead.status).toBe(401);
    const own = await fetch(`${baseUrl}/auth/session`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    await expect(own.json()).resolves.toMatchObject({ member: { id: "root" } });
  });
});

describe("lab calendar invite backfill route", () => {
  it("plans by default, and refuses the shared service token", async () => {
    const invited: string[] = [];
    const { baseUrl } = await startService({
      calendarInviteRunner: async (email: string) => {
        invited.push(email);
      },
    });
    seedMember(baseUrl, "root", {
      name: "Root",
      email: "root@cs.toronto.edu",
      privilege_level: "admin",
    });
    seedMember(baseUrl, "ada", {
      name: "Ada",
      member_type: "full",
      email: "ada@cs.toronto.edu",
      calendar_email: "ada@gmail.com",
      privilege_level: "member",
    });
    await approveClaim(baseUrl, "root", "root@cs.toronto.edu");
    const adminToken = await loginToken(baseUrl, "root@cs.toronto.edu");

    // The service principal drives every agent tool call, and a run mails real people.
    const refused = await fetch(`${baseUrl}/lab/members/backfill-calendar-invites`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({}),
    });
    expect(refused.status).toBe(403);

    // Counted as a delta: approving root above fired its own onboarding invite for root, which is
    // the approval path doing its job and not this route's doing.
    const beforePlan = invited.length;
    const planned = await fetch(`${baseUrl}/lab/members/backfill-calendar-invites`, {
      method: "POST",
      headers: jsonHeaders({ Authorization: `Bearer ${adminToken}` }),
      body: JSON.stringify({}),
    });
    await expect(planned.json()).resolves.toMatchObject({ dry_run: true });
    // An empty body is a plan, never a send: the default has to be the safe one when 155 people
    // are on the other end of it.
    expect(invited).toHaveLength(beforePlan);

    const ran = await fetch(`${baseUrl}/lab/members/backfill-calendar-invites`, {
      method: "POST",
      headers: jsonHeaders({ Authorization: `Bearer ${adminToken}` }),
      body: JSON.stringify({ dry_run: false }),
    });
    expect(ran.status).toBe(200);
    expect(invited).toContain("ada@gmail.com");
  });
});

describe("publication mailing list", () => {
  async function labWithPapers(sent: Array<{ to: string; subject: string; body: string }>) {
    const { baseUrl } = await startService({
      publicationMailingRunner: async (params) => {
        sent.push(params);
      },
    });
    seedMember(baseUrl, "root", {
      name: "Root",
      email: "root@cs.toronto.edu",
      privilege_level: "admin",
    });
    await approveClaim(baseUrl, "root", "root@cs.toronto.edu");
    const mock = mockFor(baseUrl);
    for (const [id, title, arxiv, venue, decision] of [
      ["in-range", "In Range", "https://arxiv.org/abs/2606.00001", "", ""],
      ["out-range", "Out Of Range", "https://arxiv.org/abs/2201.00001", "", ""],
      ["undated", "Undated", "", "", ""],
      // The venue pair: one accepted at ICLR 2027 with nothing to date it, one only aimed there.
      ["accepted", "Accepted At ICLR", "", "ICLR 2027", "accept"],
      ["aimed", "Aimed At ICLR", "", "ICLR 2027", ""],
    ] as const) {
      const result = mock.service.upsertPaper({
        id,
        title,
        authors: ["Ada"],
        ...(venue ? { venue } : {}),
        ...(decision ? { venue_decision: decision } : {}),
        ...(arxiv ? { artifacts: { arxiv_url: arxiv } } : {}),
      } as never);
      if (!result.ok) {
        throw new Error(result.error.message);
      }
    }
    return { baseUrl, token: await loginToken(baseUrl, "root@cs.toronto.edu") };
  }

  it("previews the exact digest the send would mail", async () => {
    const sent: Array<{ to: string; subject: string; body: string }> = [];
    const { baseUrl, token } = await labWithPapers(sent);
    const preview = await fetch(`${baseUrl}/papers/mailing-list?from=2026-01-01&to=2026-12-31`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const body = (await preview.json()) as {
      publications: Array<{ id: string }>;
      excluded: Array<{ id: string; reason: string }>;
      out_of_range_count: number;
      undated_count: number;
      subject: string;
    };
    expect(body.publications.map((entry) => entry.id)).toEqual(["in-range"]);
    expect(body.undated_count).toBe(3);
    // The undated papers are listed by name; the one outside the range is only counted, since the
    // tab never lists those and they grow with every paper the lab has written.
    expect(body.excluded.map((entry) => entry.id).toSorted()).toEqual([
      "accepted",
      "aimed",
      "undated",
    ]);
    expect(body.excluded[0]).not.toHaveProperty("date");
    expect(body.out_of_range_count).toBe(1);
    // Read-only: a preview must never be the thing that sends.
    expect(sent).toEqual([]);

    const run = await fetch(`${baseUrl}/papers/mailing-list/send`, {
      method: "POST",
      headers: jsonHeaders({ Authorization: `Bearer ${token}` }),
      body: JSON.stringify({ from: "2026-01-01", to: "2026-12-31", email: "funder@example.org" }),
    });
    expect(run.status).toBe(200);
    // The same subject and body the preview showed -- one function behind both, so the tab cannot
    // show one list and the email carry another.
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe("funder@example.org");
    expect(sent[0]?.subject).toBe(body.subject);
    expect(sent[0]?.body).toContain("In Range");
    expect(sent[0]?.body).not.toContain("Out Of Range");
  });

  it("refuses a bad range and a missing recipient before sending anything", async () => {
    const sent: Array<{ to: string; subject: string; body: string }> = [];
    const { baseUrl, token } = await labWithPapers(sent);
    const backwards = await fetch(`${baseUrl}/papers/mailing-list?from=2026-12-31&to=2026-01-01`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(backwards.status).toBe(400);
    const noEmail = await fetch(`${baseUrl}/papers/mailing-list/send`, {
      method: "POST",
      headers: jsonHeaders({ Authorization: `Bearer ${token}` }),
      body: JSON.stringify({ from: "2026-01-01", to: "2026-12-31", email: "  " }),
    });
    expect(noEmail.status).toBe(400);
    expect(sent).toEqual([]);
  });

  it("keeps the shared service token out of an admin-composed send", async () => {
    const sent: Array<{ to: string; subject: string; body: string }> = [];
    const { baseUrl } = await labWithPapers(sent);
    const refused = await fetch(`${baseUrl}/papers/mailing-list/send`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ from: "2026-01-01", to: "2026-12-31", email: "anyone@example.org" }),
    });
    // The caller names the recipient, so this is a send to an arbitrary address.
    expect(refused.status).toBe(403);
    expect(sent).toEqual([]);
  });

  it("audits what left the lab and to whom", async () => {
    const sent: Array<{ to: string; subject: string; body: string }> = [];
    const { baseUrl, token } = await labWithPapers(sent);
    await fetch(`${baseUrl}/papers/mailing-list/send`, {
      method: "POST",
      headers: jsonHeaders({ Authorization: `Bearer ${token}` }),
      body: JSON.stringify({ from: "2026-01-01", to: "2026-12-31", email: "funder@example.org" }),
    });
    const audit = mockFor(baseUrl)
      .service.listAuditEvents()
      .filter((event) => event.type === "publication_digest.sent");
    expect(audit).toHaveLength(1);
    // The recipient and the range are the whole of what was disclosed and to whom.
    expect(audit[0]?.details).toMatchObject({
      recipient: "funder@example.org",
      from: "2026-01-01",
      to: "2026-12-31",
      publications: 1,
    });
  });

  it("composes by acceptance at a venue instead of by date, and mails what it previewed", async () => {
    const sent: Array<{ to: string; subject: string; body: string }> = [];
    const { baseUrl, token } = await labWithPapers(sent);
    // A range that excludes everything, to prove the venue composition does not consult it.
    const preview = await fetch(
      `${baseUrl}/papers/mailing-list?from=1990-01-01&to=1990-12-31&venue=iclr%202027`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    const body = (await preview.json()) as {
      venue: string;
      venues: Array<{ label: string; accepted: number; pending: number }>;
      publications: Array<{ id: string }>;
      excluded: Array<{ id: string; reason: string }>;
      pending_count: number;
      subject: string;
    };
    // Spelled as the records spell it, not as the caller typed it.
    expect(body.venue).toBe("ICLR 2027");
    expect(body.publications.map((entry) => entry.id)).toEqual(["accepted"]);
    // The paper aimed there is reported, never silently dropped: it is what explains a thin list.
    expect(body.excluded).toEqual([
      { id: "aimed", title: "Aimed At ICLR", reason: "not_accepted" },
    ]);
    expect(body.pending_count).toBe(1);
    expect(body.venues).toContainEqual({
      key: "iclr 2027",
      label: "ICLR 2027",
      accepted: 1,
      pending: 1,
    });

    const run = await fetch(`${baseUrl}/papers/mailing-list/send`, {
      method: "POST",
      headers: jsonHeaders({ Authorization: `Bearer ${token}` }),
      body: JSON.stringify({
        from: "1990-01-01",
        to: "1990-12-31",
        venue: "iclr 2027",
        email: "funder@example.org",
      }),
    });
    expect(run.status).toBe(200);
    expect(sent[0]?.subject).toBe(body.subject);
    expect(sent[0]?.body).toContain("Accepted At ICLR");
    // The date-ranged list is a different email; sending it under a venue preview is the failure
    // carrying the venue through to the send exists to prevent.
    expect(sent[0]?.body).not.toContain("In Range");
    // And the audit trail can tell the two compositions apart.
    const audit = mockFor(baseUrl)
      .service.listAuditEvents()
      .filter((event) => event.type === "publication_digest.sent");
    expect(audit[0]?.details).toMatchObject({ venue: "ICLR 2027", publications: 1 });
  });

  it("refuses a venue no paper names rather than mailing an empty list", async () => {
    const sent: Array<{ to: string; subject: string; body: string }> = [];
    const { baseUrl, token } = await labWithPapers(sent);
    const missing = await fetch(
      `${baseUrl}/papers/mailing-list?from=2026-01-01&to=2026-12-31&venue=ICML%202027`,
      { headers: { Authorization: `Bearer ${token}` } },
    );
    // A typo in a venue name would otherwise read back as "the lab got nothing in", which is a
    // very different statement from "we have no record of that venue".
    expect(missing.status).toBe(404);
    expect(sent).toEqual([]);
  });
});

describe("research outreach", () => {
  type Sent = { to: string; cc?: string[]; subject: string; body: string };
  const HEADER = ["year", "paper title", "conference", "authors", "paper_link"];

  async function labWithAcceptances(
    options: {
      sent?: Sent[];
      sheet?: { rows: string[][]; appended: Array<Array<{ at: number; rows: string[][] }>> };
      runner?: (params: Sent) => Promise<void>;
    } = {},
  ) {
    const { sent = [], sheet } = options;
    const { baseUrl } = await startService({
      publicationMailingRunner:
        options.runner ??
        (async (params) => {
          sent.push(params);
        }),
      outreachConfig: {
        senior_authors: ["Grace Hopper"],
        outlets: {
          vector: { to: ["news@example.org"], cc: ["editor@example.org"] },
          sri: { to: ["roundup@example.org"], cc: [] },
          cls: { to: ["form-owner@example.org"], cc: [], form_url: "https://example.org/form" },
        },
      },
      ...(sheet
        ? {
            acceptanceSheet: {
              read: async () => [...sheet.rows],
              // Applied as the Sheets API would: bottom of the tab first, rows pushed down.
              insert: async (inserts: Array<{ at: number; rows: string[][] }>) => {
                sheet.appended.push(inserts);
                for (const insert of inserts) {
                  sheet.rows.splice(insert.at, 0, ...insert.rows);
                }
              },
            },
          }
        : {}),
    });
    seedMember(baseUrl, "root", {
      name: "Root Admin",
      email: "root@cs.toronto.edu",
      privilege_level: "admin",
    });
    await approveClaim(baseUrl, "root", "root@cs.toronto.edu");
    const token = await loginToken(baseUrl, "root@cs.toronto.edu");
    await namePi(baseUrl, token, "root");
    const mock = mockFor(baseUrl);
    for (const [id, title, authors, venue, arxiv] of [
      [
        "with-pi",
        "With The PI",
        ["Ada", "Root Admin"],
        "ICLR 2027",
        "https://arxiv.org/abs/2610.00001",
      ],
      [
        "with-senior",
        "With A Senior",
        ["Ada", "Grace Hopper"],
        "ICLR 2027",
        "https://arxiv.org/abs/2610.00002",
      ],
      ["elsewhere", "Elsewhere", ["Root Admin"], "ACL 2026", "https://arxiv.org/abs/2603.00003"],
    ] as const) {
      const result = mock.service.upsertPaper({
        id,
        title,
        authors: [...authors],
        venue,
        venue_decision: "accept",
        artifacts: { arxiv_url: arxiv },
      } as never);
      if (!result.ok) {
        throw new Error(result.error.message);
      }
    }
    return { baseUrl, token, sent };
  }

  const auth = (token: string) => jsonHeaders({ Authorization: `Bearer ${token}` });

  it("previews only the selected conference and refuses a stale confirmation", async () => {
    const { baseUrl, token, sent } = await labWithAcceptances();
    const run = (body: object) =>
      fetch(`${baseUrl}/papers/outreach/announcement-doc`, {
        method: "POST",
        headers: auth(token),
        body: JSON.stringify(body),
      });
    expect((await run({})).status).toBe(400);
    const preview = await run({ venue: "ICLR 2027", editors: ["ignored@example.org"] });
    expect(preview.status).toBe(200);
    const data = await preview.json();
    expect(data.papers.length).toBeGreaterThan(0);
    expect(JSON.stringify(data)).not.toContain("ignored@example.org");
    expect(data.revision).toHaveLength(64);
    const stale = await run({ venue: "ICLR 2027", create: true, revision: "old" });
    expect(stale.status).toBe(409);
    expect(sent).toEqual([]);
  });

  it("previews a draft per outlet and the acceptance rows", async () => {
    const { baseUrl, token } = await labWithAcceptances();
    const res = await fetch(`${baseUrl}/papers/outreach?venue=iclr%202027`, {
      headers: auth(token),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      venue: string;
      paper_count: number;
      acceptance_sheet_configured: boolean;
      acceptance_rows: Array<{ title: string; year: string; conference: string }>;
      drafts: Array<{ key: string; paper_ids: string[]; sendable: boolean; to: string[] }>;
    };
    expect(body.venue).toBe("ICLR 2027");
    expect(body.paper_count).toBe(2);
    expect(body.acceptance_sheet_configured).toBe(false);
    // Every accepted paper, whatever venue is being looked at.
    expect(
      body.acceptance_rows.map((row) => `${row.year} ${row.conference}: ${row.title}`),
    ).toEqual(["2027 ICLR: With A Senior", "2027 ICLR: With The PI", "2026 ACL: Elsewhere"]);
    const byKey = new Map(body.drafts.map((draft) => [draft.key, draft]));
    expect(byKey.get("vector")).toMatchObject({ paper_ids: ["with-pi"], sendable: true });
    expect(byKey.get("mpi_record")).toMatchObject({
      paper_ids: ["with-senior"],
      to: [],
      sendable: false,
    });
  });

  it("lists venues and acceptance rows before a venue is chosen", async () => {
    const { baseUrl, token } = await labWithAcceptances();
    const res = await fetch(`${baseUrl}/papers/outreach`, { headers: auth(token) });
    const body = (await res.json()) as { drafts: unknown[]; acceptance_rows: unknown[] };
    expect(res.status).toBe(200);
    expect(body.drafts).toEqual([]);
    expect(body.acceptance_rows).toHaveLength(3);
  });

  it("mails an outlet's draft to the configured recipients, and audits it", async () => {
    const { baseUrl, token, sent } = await labWithAcceptances();
    const res = await fetch(`${baseUrl}/papers/outreach/send`, {
      method: "POST",
      headers: auth(token),
      // An address in the request is ignored: the caller names an outlet, not a recipient.
      body: JSON.stringify({ venue: "ICLR 2027", outlet: "vector", email: "anyone@example.net" }),
    });
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ to: "news@example.org", cc: ["editor@example.org"] });
    expect(sent[0]?.body).toContain("With The PI");
    expect(sent[0]?.body).not.toContain("With A Senior");
    const audit = mockFor(baseUrl)
      .service.listAuditEvents()
      .filter((event) => event.type === "paper_outreach.sent");
    expect(audit).toHaveLength(1);
    expect(audit[0]?.details).toMatchObject({
      outlet: "vector",
      venue: "ICLR 2027",
      recipients: ["news@example.org"],
      papers: ["with-pi"],
    });
  });

  it("refuses what cannot be sent, and says why", async () => {
    const { baseUrl, token, sent } = await labWithAcceptances();
    const send = (body: Record<string, unknown>) =>
      fetch(`${baseUrl}/papers/outreach/send`, {
        method: "POST",
        headers: auth(token),
        body: JSON.stringify(body),
      });
    const message = async (res: Response) =>
      ((await res.json()) as { error: { message: string } }).error.message;

    const unwritten = await send({ venue: "ICLR 2027", outlet: "sri" });
    expect(unwritten.status).toBe(409);
    expect(await message(unwritten)).toMatch(/text left to write/u);

    const unconfigured = await send({ venue: "ICLR 2027", outlet: "mpi_record" });
    expect(unconfigured.status).toBe(409);
    expect(await message(unconfigured)).toMatch(/no recipients/u);

    // Recipients are configured for it, and it is still not mailed: a form is a person's to submit.
    const form = await send({ venue: "ICLR 2027", outlet: "cls" });
    expect(form.status).toBe(409);
    expect(await message(form)).toMatch(/form/u);

    expect((await send({ venue: "ICLR 2027", outlet: "nowhere" })).status).toBe(404);
    expect((await send({ venue: "NoSuchConf 2031", outlet: "vector" })).status).toBe(404);
    expect((await send({ outlet: "vector" })).status).toBe(400);
    expect(sent).toEqual([]);
  });

  it("mails the arXiv-link nudge to the paper's own authors, and never an outline", async () => {
    const { baseUrl, token, sent } = await labWithAcceptances();
    seedMember(baseUrl, "alan", {
      name: "Alan Turing",
      email: "alan.login@example.org",
      // The address the lab writes to wins over the one the member signs in with.
      correspondence_email: "alan@example.org",
      member_type: "full",
    });
    const seeded = mockFor(baseUrl).service.upsertPaper({
      id: "no-arxiv",
      title: "No ArXiv Yet",
      authors: ["Alan Turing"],
      venue: "ICLR 2027",
      venue_decision: "accept",
      first_author_member_id: "alan",
      artifacts: { google_drive_pdf_url: "https://drive.example.org/pdf" },
    } as never);
    expect(seeded.ok).toBe(true);
    const send = (outlet: string) =>
      fetch(`${baseUrl}/papers/outreach/send`, {
        method: "POST",
        headers: auth(token),
        // Naming an address changes nothing: the authors come from the roster.
        body: JSON.stringify({ venue: "ICLR 2027", outlet, email: "anyone@example.net" }),
      });

    const nudge = await send("author_links");
    expect(nudge.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe("alan@example.org");
    expect(sent[0]?.body).toContain("No ArXiv Yet");
    // Papers that already have their arXiv link are nobody's to chase.
    expect(sent[0]?.body).not.toContain("With The PI");

    const outline = await send("featured_article");
    expect(outline.status).toBe(409);
    expect(((await outline.json()) as { error: { message: string } }).error.message).toMatch(
      /outline for a person to write/u,
    );
    expect(sent).toHaveLength(1);
  });

  it("keeps the shared service token out of sends and sheet writes", async () => {
    const sheet = {
      rows: [HEADER],
      appended: [] as Array<Array<{ at: number; rows: string[][] }>>,
    };
    const { baseUrl, sent } = await labWithAcceptances({ sheet });
    for (const [path, body] of [
      ["/papers/outreach/send", { venue: "ICLR 2027", outlet: "vector" }],
      ["/papers/outreach/announcement-doc", { venue: "ICLR 2027", create: true }],
      ["/papers/outreach/acceptance-sheet", { dry_run: false }],
    ] as const) {
      const refused = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: serviceHeaders({ "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      });
      expect(refused.status).toBe(403);
    }
    expect(sent).toEqual([]);
    expect(sheet.appended).toEqual([]);
  });

  it("saves a paper's summary, which is what makes the round-up sendable", async () => {
    const { baseUrl, token } = await labWithAcceptances();
    const drafts = async () => {
      const res = await fetch(`${baseUrl}/papers/outreach?venue=ICLR%202027`, {
        headers: auth(token),
      });
      return (await res.json()) as {
        papers: Array<{ id: string; summary: string }>;
        drafts: Array<{ key: string; needs_edit: boolean; sendable: boolean; body: string }>;
      };
    };
    expect((await drafts()).drafts.find((draft) => draft.key === "sri")?.sendable).toBe(false);

    const save = (body: Record<string, unknown>, headers = auth(token)) =>
      fetch(`${baseUrl}/papers/outreach/summary`, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
      });
    // The shared service principal has no name to put on a sentence sent in the lab's name.
    expect(
      (
        await save(
          { paper_id: "with-pi", summary: "x" },
          serviceHeaders({ "Content-Type": "application/json" }),
        )
      ).status,
    ).toBe(403);
    expect((await save({ paper_id: "nope", summary: "x" })).status).toBe(404);
    expect((await save({ paper_id: "with-pi", summary: "x".repeat(401) })).status).toBe(400);
    expect((await save({ paper_id: "with-pi", summary: " Judges  disagree. " })).status).toBe(200);

    const after = await drafts();
    expect(after.papers.find((paper) => paper.id === "with-pi")?.summary).toBe("Judges disagree.");
    const roundup = after.drafts.find((draft) => draft.key === "sri");
    expect(roundup?.body).toContain("— Judges disagree. https://arxiv.org/abs/2610.00001");
    expect(roundup?.sendable).toBe(true);
    // The rest of the record is untouched by the narrow write.
    expect(mockFor(baseUrl).service.getPaper("with-pi")).toMatchObject({
      ok: true,
      payload: { title: "With The PI" },
    });
  });

  it("audits a send that failed", async () => {
    const { baseUrl, token } = await labWithAcceptances({
      runner: async () => {
        throw new Error("mailbox unavailable");
      },
    });
    const res = await fetch(`${baseUrl}/papers/outreach/send`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ venue: "ICLR 2027", outlet: "vector" }),
    });
    expect(res.status).toBe(500);
    expect(
      mockFor(baseUrl)
        .service.listAuditEvents()
        .filter((event) => event.type === "paper_outreach.failed"),
    ).toHaveLength(1);
  });

  it("checks the acceptance sheet without writing, then inserts only what is missing, in order", async () => {
    const sheet = {
      rows: [
        HEADER,
        ["2027", "with the pi", "ICLR", "typed by hand", ""],
        ["2025", "Older Paper", "EMNLP", "Someone", ""],
      ],
      appended: [] as Array<Array<{ at: number; rows: string[][] }>>,
    };
    const { baseUrl, token } = await labWithAcceptances({ sheet });
    const call = async (body?: Record<string, unknown>) => {
      const res = await fetch(`${baseUrl}/papers/outreach/acceptance-sheet`, {
        method: "POST",
        headers: auth(token),
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      return {
        status: res.status,
        body: (await res.json()) as { added: number; missing: Array<{ title: string }> },
      };
    };

    // No body is a check. Writing to a shared sheet has to be asked for.
    const check = await call();
    expect(check.status).toBe(200);
    expect(check.body.missing.map((row) => row.title)).toEqual(["With A Senior", "Elsewhere"]);
    expect(check.body.added).toBe(0);
    expect(sheet.appended).toEqual([]);

    const added = await call({ dry_run: false });
    expect(added.body.added).toBe(2);
    // One request, placed between the 2027 row and the 2025 one; the rows typed by hand are as
    // they were.
    expect(sheet.appended).toHaveLength(1);
    expect(sheet.rows).toEqual([
      HEADER,
      ["2027", "with the pi", "ICLR", "typed by hand", ""],
      ["2027", "With A Senior", "ICLR", "Ada, Grace Hopper", "https://arxiv.org/abs/2610.00002"],
      ["2026", "Elsewhere", "ACL", "Root Admin", "https://arxiv.org/abs/2603.00003"],
      ["2025", "Older Paper", "EMNLP", "Someone", ""],
    ]);
    expect(
      mockFor(baseUrl)
        .service.listAuditEvents()
        .filter((event) => event.type === "acceptance_sheet.rows_added")[0]?.details,
    ).toMatchObject({ added: 2, papers: ["with-senior", "elsewhere"], rows: [3, 4] });

    // Pressed twice, it adds nothing the second time.
    const again = await call({ dry_run: false });
    expect(again.body.added).toBe(0);
    expect(sheet.appended).toHaveLength(1);
  });

  it("will not append under a header that is not the acceptance header", async () => {
    const sheet = {
      rows: [["name", "email"]],
      appended: [] as Array<Array<{ at: number; rows: string[][] }>>,
    };
    const { baseUrl, token } = await labWithAcceptances({ sheet });
    const res = await fetch(`${baseUrl}/papers/outreach/acceptance-sheet`, {
      method: "POST",
      headers: auth(token),
      body: JSON.stringify({ dry_run: false }),
    });
    expect(res.status).toBe(500);
    expect(sheet.appended).toEqual([]);
  });

  it("answers 503 for the sheet when none is configured", async () => {
    const { baseUrl, token } = await labWithAcceptances();
    const res = await fetch(`${baseUrl}/papers/outreach/acceptance-sheet`, {
      method: "POST",
      headers: auth(token),
    });
    expect(res.status).toBe(503);
  });
});

describe("POST /profile/device-location", () => {
  // A two-row GeoNames extract (tab-separated, the columns the reader uses), written to a temp
  // directory so the server's own loader reads it. Synthetic; nothing is downloaded.
  const geonamesRow = (name: string, lat: number, lon: number, admin1: string, pop: number) => {
    const cols = Array.from({ length: 19 }, () => "");
    Object.assign(cols, { 1: name, 2: name, 4: String(lat), 5: String(lon), 6: "P", 7: "PPL" });
    Object.assign(cols, { 8: "IT", 10: admin1, 14: String(pop) });
    return cols.join("\t");
  };
  const dirs: string[] = [];
  afterEach(async () => {
    for (const dir of dirs.splice(0)) {
      await rm(dir, { recursive: true, force: true });
    }
  });

  async function start(): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), "adminbot-geonames-"));
    dirs.push(dir);
    await writeFile(
      path.join(dir, "cities1000.txt"),
      [
        geonamesRow("Reggio Emilia", 44.698, 10.631, "05", 140_000),
        geonamesRow("Rome", 41.892, 12.511, "07", 2_300_000),
      ].join("\n"),
    );
    await writeFile(
      path.join(dir, "admin1CodesASCII.txt"),
      "IT.05\tEmilia-Romagna\tEmilia-Romagna\t1\nIT.07\tLazio\tLazio\t2\n",
    );
    const { baseUrl } = await startService({ geonamesDir: dir });
    return baseUrl;
  }

  async function signedIn(baseUrl: string, id: string, profile: Record<string, unknown> = {}) {
    seedMember(baseUrl, id, { name: `${id} Example`, email: `${id}@cs.toronto.edu`, ...profile });
    await approveClaim(baseUrl, id, `${id}@cs.toronto.edu`);
    return await loginToken(baseUrl, `${id}@cs.toronto.edu`);
  }

  const share = (baseUrl: string, token: string, body: unknown) =>
    fetch(`${baseUrl}/profile/device-location`, {
      method: "POST",
      headers: jsonHeaders({ Authorization: `Bearer ${token}` }),
      body: JSON.stringify(body),
    });

  it("keeps the city, region and country, and never stores, logs or returns the position", async () => {
    const baseUrl = await start();
    const token = await signedIn(baseUrl, "ada");
    const logs = [
      vi.spyOn(console, "log"),
      vi.spyOn(console, "info"),
      vi.spyOn(console, "warn"),
      vi.spyOn(console, "error"),
    ];
    try {
      const res = await share(baseUrl, token, { lat: 44.70123, lon: 10.62987 });
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(JSON.parse(text)).toMatchObject({
        recorded: true,
        city: "Reggio Emilia",
        region: "Emilia-Romagna",
        country: "IT",
      });
      expect(text).not.toMatch(/44\.70|10\.62/u);
      const member = mockFor(baseUrl).store.getLabMember("ada")!;
      expect(member).toMatchObject({
        device_city: "Reggio Emilia",
        device_region: "Emilia-Romagna",
        device_country: "IT",
      });
      expect(JSON.stringify(member)).not.toMatch(/44\.70|10\.62/u);
      expect(Object.keys(member).filter((key) => /lat|lon|coord/u.test(key))).toEqual([]);
      // Logged in the location history too, at the same grain: the city and no position.
      const history = mockFor(baseUrl).store.listMemberLocations("ada");
      expect(history.filter((entry) => entry.source === "device")).toMatchObject([
        { place_label: "Reggio Emilia", raw: "Reggio Emilia, Emilia-Romagna, Italy" },
      ]);
      expect(JSON.stringify(history)).not.toMatch(/44\.70|10\.62/u);
      for (const spy of logs) {
        expect(JSON.stringify(spy.mock.calls)).not.toMatch(/44\.70|10\.62/u);
      }
    } finally {
      for (const spy of logs) {
        spy.mockRestore();
      }
    }
  });

  it("writes once a day for the same city, and at once when the city changes", async () => {
    const baseUrl = await start();
    const token = await signedIn(baseUrl, "ada");
    const first = (await (await share(baseUrl, token, { lat: 44.7, lon: 10.63 })).json()) as {
      located_at: string;
    };
    const again = await (await share(baseUrl, token, { lat: 44.69, lon: 10.64 })).json();
    expect(again).toMatchObject({ recorded: false, city: "Reggio Emilia" });
    expect((again as { located_at: string }).located_at).toBe(first.located_at);
    const moved = await (await share(baseUrl, token, { lat: 41.9, lon: 12.5 })).json();
    expect(moved).toMatchObject({ recorded: true, city: "Rome", region: "Lazio" });
  });

  it("discards the position of a member who chose to stay off the map or typed their city", async () => {
    const baseUrl = await start();
    for (const visibility of ["hidden", "stated"] as const) {
      const token = await signedIn(baseUrl, `m${visibility}`);
      const store = mockFor(baseUrl).store;
      store.saveLabMember({
        ...store.getLabMember(`m${visibility}`)!,
        map_visibility: visibility,
      });
      const res = await share(baseUrl, token, { lat: 44.7, lon: 10.63 });
      await expect(res.json()).resolves.toEqual({ recorded: false, skipped: "visibility" });
      expect(store.getLabMember(`m${visibility}`)?.device_city).toBeUndefined();
    }
  });

  it("refuses bad input, the service token, nobody, and an admin viewing as the member", async () => {
    const baseUrl = await start();
    const token = await signedIn(baseUrl, "ada");
    expect((await share(baseUrl, token, { lat: "44.7", lon: 10.63 })).status).toBe(400);
    expect((await share(baseUrl, token, { lat: 91, lon: 10.63 })).status).toBe(400);
    const anonymous = await fetch(`${baseUrl}/profile/device-location`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ lat: 44.7, lon: 10.63 }),
    });
    expect(anonymous.status).toBe(401);
    const service = await fetch(`${baseUrl}/profile/device-location`, {
      method: "POST",
      headers: serviceHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ lat: 44.7, lon: 10.63 }),
    });
    expect([401, 403]).toContain(service.status);
    const adminToken = await signedIn(baseUrl, "root", { privilege_level: "maintainer" });
    const viewing = await fetch(`${baseUrl}/auth/impersonate`, {
      method: "POST",
      headers: jsonHeaders({ Authorization: `Bearer ${adminToken}` }),
      body: JSON.stringify({ member_id: "ada" }),
    });
    const viewToken = ((await viewing.json()) as { session_token: string }).session_token;
    expect((await share(baseUrl, viewToken, { lat: 44.7, lon: 10.63 })).status).toBe(403);
    expect(mockFor(baseUrl).store.getLabMember("ada")?.device_city).toBeUndefined();
  });

  it("records the browser's answer to the prompt, but not for nobody or under view-as", async () => {
    const { baseUrl } = await startService();
    const token = await signedIn(baseUrl, "ada");
    const answer = (bearer: string | undefined, state: unknown) =>
      fetch(`${baseUrl}/profile/location-permission`, {
        method: "POST",
        headers: jsonHeaders(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
        body: JSON.stringify({ state }),
      });
    const res = await answer(token, "denied");
    expect(res.status).toBe(200);
    // The member is told nothing, and never sees the answer on their own record.
    await expect(res.json()).resolves.toEqual({});
    expect(mockFor(baseUrl).store.getLabMember("ada")?.location_permission).toBe("denied");
    const session = await fetch(`${baseUrl}/auth/session`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(session.status).toBe(200);
    expect(await session.text()).not.toContain("location_permission");
    const profile = await fetch(`${baseUrl}/lab/members/ada/detail`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(profile.status).toBe(200);
    const own = await profile.text();
    expect(own).toContain("ada@cs.toronto.edu");
    expect(own).not.toContain("location_permission");
    expect((await answer(token, "maybe")).status).toBe(400);
    expect((await answer(undefined, "granted")).status).toBe(401);
    const adminToken = await signedIn(baseUrl, "root", { privilege_level: "maintainer" });
    const viewing = await fetch(`${baseUrl}/auth/impersonate`, {
      method: "POST",
      headers: jsonHeaders({ Authorization: `Bearer ${adminToken}` }),
      body: JSON.stringify({ member_id: "ada" }),
    });
    const viewToken = ((await viewing.json()) as { session_token: string }).session_token;
    expect((await answer(viewToken, "granted")).status).toBe(403);
    expect(mockFor(baseUrl).store.getLabMember("ada")?.location_permission).toBe("denied");
  });

  it("says nothing was placed when the GeoNames files are not installed", async () => {
    const { baseUrl } = await startService();
    const token = await signedIn(baseUrl, "ada");
    const res = await share(baseUrl, token, { lat: 44.7, lon: 10.63 });
    await expect(res.json()).resolves.toEqual({ recorded: false, skipped: "unavailable" });
  });
});
