// The RA List routes and the run an admin's approval starts. What is tested: nothing happens while
// the switch is off; the CLI and the browser only *file* a proposal; the approved run onboards (or
// offboards) as the approving admin, fills the profile from the row, and answers the comment only
// when the lab has replies on. All data is synthetic.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminBotStoredProposal } from "../contracts/actions.js";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import type { DriveComment } from "../connectors/gog-drive-comments.js";
import type { AdminBotOnboardingSender } from "../workflows/onboarding/guide-sender.js";
import { createAdminBotMockService } from "./server.js";

const SERVICE_TOKEN = "test-service-token";
const RA_SHEET = "ra_list_sheet_0123456789";
const MEMBER_HEADER = [
  "Name",
  "Member Type",
  "Email for correspondence (the more professional the better)",
  "Slack email",
];
const RA_ROWS = [
  ["Timestamp", "Email Address", "Full Name", "Personal website", "Which city are you in?", "Hours per week"],
  ["2026-12-01 10:00:00", "ada@example.org", "Ada Example", "https://ada.example.org", "Toronto", "20"],
];

const running: Array<ReturnType<typeof createAdminBotMockService>> = [];

afterEach(async () => {
  while (running.length > 0) {
    const mock = running.pop();
    if (!mock) continue;
    await new Promise<void>((resolve, reject) => {
      mock.server.close((error) => (error ? reject(error) : resolve()));
    });
    mock.close();
  }
});

async function startService(options: { comments?: DriveComment[] } = {}) {
  const replies: Array<{ commentId: string; content: string; resolve: boolean }> = [];
  const onboardingSender = (async () => ({
    ok: true,
    payload: { template_id: "member", subject: "Welcome", body: "Hi" },
  })) as unknown as AdminBotOnboardingSender;
  const mock = createAdminBotMockService({
    serviceToken: SERVICE_TOKEN,
    calendarInviteRunner: async () => {},
    accountApprovedEmailRunner: async () => {},
    dcsFormRunner: async () => {},
    executor: { execute: async () => ({ handled: true }) },
    onboardingSender,
    memberSheet: {
      spreadsheetId: "member-sheet",
      tab: "Roster",
      read: vi.fn(async () => [MEMBER_HEADER]),
    },
    raListGoogle: {
      readRows: vi.fn(async () => RA_ROWS),
      comments: {
        listOpen: vi.fn(async () => options.comments ?? []),
        reply: vi.fn(async (_file: string, commentId: string, content: string, resolve: boolean) => {
          replies.push({ commentId, content, resolve });
          return { reply_id: `reply-${replies.length}` };
        }),
      },
    },
  });
  await new Promise<void>((resolve, reject) => {
    mock.server.once("error", reject);
    mock.server.listen(0, "127.0.0.1", () => {
      mock.server.off("error", reject);
      resolve();
    });
  });
  const address = mock.server.address();
  if (!address || typeof address === "string") throw new Error("missing mock service address");
  running.push(mock);
  for (const member of [
    { id: "admin", name: "Admin", email: "admin@example.org", privilege_level: "admin" as const },
    { id: "bob", name: "Bob Example", email: "bob@example.org", member_type: "full" as const },
  ]) {
    const saved = mock.service.upsertLabMember(withCompleteProfile(member));
    if (!saved.ok) throw new Error(saved.error.message);
  }
  return { baseUrl: `http://127.0.0.1:${address.port}`, mock, replies };
}

async function adminToken(
  mock: ReturnType<typeof createAdminBotMockService>,
  baseUrl: string,
): Promise<string> {
  const headers = { "Content-Type": "application/json" };
  await fetch(`${baseUrl}/auth/claim`, {
    method: "POST",
    headers,
    body: JSON.stringify({ member_id: "admin", email: "admin@example.org", password: "correcthorse" }),
  });
  const pending = await fetch(`${baseUrl}/auth/registrations?status=pending`, {
    headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
  });
  const registration = (
    (await pending.json()) as { registrations: Array<{ id: string; member_id?: string }> }
  ).registrations.find((entry) => entry.member_id === "admin");
  if (!registration) throw new Error("no pending registration for admin");
  const approved = await mock.auth.approveRegistration(registration.id, "seed-admin");
  if (!approved.ok) throw new Error(approved.error.message);
  const res = await fetch(`${baseUrl}/auth/login`, {
    method: "POST",
    headers,
    body: JSON.stringify({ email: "admin@example.org", password: "correcthorse" }),
  });
  return ((await res.json()) as { session_token: string }).session_token;
}

function turnOn(
  mock: ReturnType<typeof createAdminBotMockService>,
  extra: { ra_list_comment_replies_enabled?: boolean; ra_list_resolve_comments?: boolean } = {},
) {
  const saved = mock.service.updateSettings({
    applicant_sheet_id: RA_SHEET,
    ra_list_intake_enabled: true,
    ...extra,
  });
  if (!saved.ok) throw new Error(saved.error.message);
}

async function post(baseUrl: string, token: string, path: string, body: unknown) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Record<string, unknown> };
}

/** Approves as the signed-in admin and runs it, as the Approvals page would. */
async function approveAndRun(
  mock: ReturnType<typeof createAdminBotMockService>,
  proposal: AdminBotStoredProposal,
) {
  const approved = mock.service.approve(proposal.id, {
    payload_hash: proposal.payload_hash,
    approver_role: "admin",
    approver_id: "admin",
  });
  if (!approved.ok) throw new Error(approved.error.message);
  const run = await mock.service.execute(proposal.id, { dry_run: false });
  if (!run.ok) throw new Error(run.error.message);
  return run.payload;
}

describe("RA List intake switch", () => {
  it("refuses every RA List route while the lab has it off", async () => {
    const { baseUrl, mock } = await startService();
    const token = await adminToken(mock, baseUrl);
    mock.service.updateSettings({ applicant_sheet_id: RA_SHEET });

    const rows = await fetch(`${baseUrl}/membership/ra-list/rows`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(rows.status).toBe(409);
    expect((await post(baseUrl, token, "/membership/ra-list/intake", { sheet_row: 2 })).status).toBe(409);
    expect((await post(baseUrl, token, "/membership/offboard", { member_id: "bob" })).status).toBe(409);
    const pending = mock.service.listPending();
    expect(pending.ok && pending.payload.proposals).toEqual([]);
  });

  it("is not reachable with the service token", async () => {
    const { baseUrl, mock } = await startService();
    turnOn(mock);
    const response = await post(baseUrl, SERVICE_TOKEN, "/membership/ra-list/intake", { sheet_row: 2 });
    expect(response.status).toBe(403);
  });
});

describe("POST /membership/ra-list/intake", () => {
  it("files a proposal, and changes nothing until an admin approves it", async () => {
    const { baseUrl, mock } = await startService();
    const token = await adminToken(mock, baseUrl);
    turnOn(mock);

    const filed = await post(baseUrl, token, "/membership/ra-list/intake", { sheet_row: 2, member_type: "full" });

    expect(filed.status).toBe(200);
    const proposal = filed.body as unknown as AdminBotStoredProposal;
    expect(proposal.type).toBe("lab_member.intake");
    expect(proposal.status).toBe("pending");
    expect(proposal.proposed_payload).toMatchObject({
      name: "Ada Example",
      email: "ada@example.org",
      member_type: "full",
      profile: { personal_website: "https://ada.example.org", current_city: "Toronto", hours_per_week: 20 },
      source: { sheet_id: RA_SHEET, sheet_row: 2 },
    });
    expect(mock.store.listLabMembers().some((member) => member.email === "ada@example.org")).toBe(false);
  });

  it("onboards as the approving admin and fills the profile from the row", async () => {
    const { baseUrl, mock } = await startService();
    const token = await adminToken(mock, baseUrl);
    turnOn(mock);
    const filed = await post(baseUrl, token, "/membership/ra-list/intake", { sheet_row: 2, member_type: "full" });

    const result = await approveAndRun(mock, filed.body as unknown as AdminBotStoredProposal);

    expect(result.status).toBe("executed");
    const ada = mock.store.listLabMembers().find((member) => member.email === "ada@example.org");
    expect(ada?.member_type).toBe("full");
    expect(ada?.current_city).toBe("Toronto");
    expect(result.artifacts?.member_id).toBe(ada?.id);
  });

  it("refuses a Member Type that would grant admin rights", async () => {
    const { baseUrl, mock } = await startService();
    const token = await adminToken(mock, baseUrl);
    turnOn(mock);
    const filed = await post(baseUrl, token, "/membership/ra-list/intake", { sheet_row: 2, member_type: "alumni" });
    expect(filed.status).toBe(400);
  });

  it("takes the row and type from the comment, and answers it when replies are on", async () => {
    const comment: DriveComment = {
      id: "c1",
      content: "onboard her as an interviewee",
      author: "Prof Example",
      created_at: "2026-12-14T10:00:00Z",
      resolved: false,
      anchor: '{"r":1,"c":2}',
      reply_count: 0,
    };
    const { baseUrl, mock, replies } = await startService({ comments: [comment] });
    const token = await adminToken(mock, baseUrl);
    turnOn(mock, { ra_list_comment_replies_enabled: true, ra_list_resolve_comments: true });

    const filed = await post(baseUrl, token, "/membership/ra-list/intake", { comment_id: "c1" });
    expect(filed.status).toBe(200);
    expect(filed.body.proposed_payload).toMatchObject({
      member_type: "interviewee",
      source: { sheet_row: 2, comment_id: "c1" },
    });
    expect(replies).toEqual([]);

    const result = await approveAndRun(mock, filed.body as unknown as AdminBotStoredProposal);

    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ commentId: "c1", resolve: true });
    expect(replies[0]?.content).toMatch(/^done: Ada Example onboarded as interviewee/u);
    expect(result.artifacts).toMatchObject({ comment_reply: "reply-1", comment_resolved: "true" });
  });

  it("says it failed on the comment, without resolving it, when the run is refused", async () => {
    const comment: DriveComment = {
      id: "c2",
      content: "onboard him",
      author: "Prof Example",
      created_at: "2026-12-14T10:00:00Z",
      resolved: false,
      anchor: '{"r":1}',
      reply_count: 0,
    };
    const { baseUrl, mock, replies } = await startService({ comments: [comment] });
    const token = await adminToken(mock, baseUrl);
    turnOn(mock, { ra_list_comment_replies_enabled: true, ra_list_resolve_comments: true });
    const filed = await post(baseUrl, token, "/membership/ra-list/intake", { comment_id: "c2" });
    // Ada joins some other way before the approval lands.
    mock.service.upsertLabMember(
      withCompleteProfile({ id: "ada", name: "Ada Example", email: "ada@example.org", member_type: "full" }),
    );

    const result = await approveAndRun(mock, filed.body as unknown as AdminBotStoredProposal);

    expect(result.status).toBe("simulated");
    expect(replies[0]?.content).toMatch(/^failed: /u);
    expect(replies[0]?.resolve).toBe(false);
  });

  it("leaves the comment alone while replies are off", async () => {
    const comment: DriveComment = {
      id: "c3",
      content: "onboard him",
      author: "Prof Example",
      created_at: "2026-12-14T10:00:00Z",
      resolved: false,
      anchor: '{"r":1}',
      reply_count: 0,
    };
    const { baseUrl, mock, replies } = await startService({ comments: [comment] });
    const token = await adminToken(mock, baseUrl);
    turnOn(mock);
    const filed = await post(baseUrl, token, "/membership/ra-list/intake", { comment_id: "c3" });
    await approveAndRun(mock, filed.body as unknown as AdminBotStoredProposal);
    expect(replies).toEqual([]);
  });
});

describe("POST /membership/offboard", () => {
  it("files an offboarding that moves the member to alumni once approved", async () => {
    const { baseUrl, mock } = await startService();
    const token = await adminToken(mock, baseUrl);
    turnOn(mock);

    const filed = await post(baseUrl, token, "/membership/offboard", { member_id: "bob" });
    expect(filed.status).toBe(200);
    expect(filed.body.type).toBe("lab_member.offboard");
    expect(mock.store.getLabMember("bob")?.member_type).toBe("full");

    await approveAndRun(mock, filed.body as unknown as AdminBotStoredProposal);
    expect(mock.store.getLabMember("bob")?.member_type).toBe("alumni");
  });

  it("refuses an unknown member", async () => {
    const { baseUrl, mock } = await startService();
    const token = await adminToken(mock, baseUrl);
    turnOn(mock);
    expect((await post(baseUrl, token, "/membership/offboard", { member_id: "nobody" })).status).toBe(404);
  });
});
