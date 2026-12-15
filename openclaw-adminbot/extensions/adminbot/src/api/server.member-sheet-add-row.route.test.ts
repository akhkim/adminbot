// POST /membership/sheet/rows -- the route in front of addMemberSheetRow. The workflow itself is
// covered in server.member-sheet-add-row.test.ts; what is tested here is who may reach it, and that
// the admin who clicked is the approver of record.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminBotStoredProposal } from "../contracts/actions.js";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import type { AdminBotOnboardingSender } from "../workflows/onboarding/guide-sender.js";
import { createAdminBotMockService } from "./server.js";

const SERVICE_TOKEN = "test-service-token";
const HEADER = [
  "Name",
  "Member Type",
  "Email for correspondence (the more professional the better)",
  "Slack email",
];

const running: Array<ReturnType<typeof createAdminBotMockService>> = [];

afterEach(async () => {
  while (running.length > 0) {
    const mock = running.pop();
    if (!mock) {
      continue;
    }
    await new Promise<void>((resolve, reject) => {
      mock.server.close((error) => (error ? reject(error) : resolve()));
    });
    mock.close();
  }
});

async function startService(
  options: { rows?: string[][]; withhold?: string; level?: "admin" | "maintainer" } = {},
) {
  const executed: AdminBotStoredProposal[] = [];
  const sent: string[] = [];
  const onboardingSender = (async (request: { email: string }) => {
    sent.push(request.email);
    return { ok: true, payload: { template_id: "member", subject: "Welcome", body: "Hi" } };
  }) as unknown as AdminBotOnboardingSender;
  const mock = createAdminBotMockService({
    serviceToken: SERVICE_TOKEN,
    calendarInviteRunner: async () => {},
    accountApprovedEmailRunner: async () => {},
    dcsFormRunner: async () => {},
    executor: {
      execute: async (proposal) => {
        if (options.withhold) {
          return { handled: true, delivered: false, reason: options.withhold };
        }
        executed.push(proposal);
        return { handled: true };
      },
    },
    onboardingSender,
    memberSheet: {
      spreadsheetId: "sheet-1",
      tab: "Roster",
      read: vi.fn(async () => [HEADER, ...(options.rows ?? [])]),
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
  if (!address || typeof address === "string") {
    throw new Error("missing mock service address");
  }
  running.push(mock);
  const admin = mock.service.upsertLabMember(
    withCompleteProfile({
      id: "admin",
      name: "Admin",
      email: "admin@cs.toronto.edu",
      privilege_level: options.level ?? "admin",
    }),
  );
  if (!admin.ok) {
    throw new Error(admin.error.message);
  }
  return { baseUrl: `http://127.0.0.1:${address.port}`, mock, executed, sent };
}

async function adminToken(
  mock: ReturnType<typeof createAdminBotMockService>,
  baseUrl: string,
): Promise<string> {
  const headers = { "Content-Type": "application/json" };
  await fetch(`${baseUrl}/auth/claim`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      member_id: "admin",
      email: "admin@cs.toronto.edu",
      password: "correcthorse",
    }),
  });
  const pending = await fetch(`${baseUrl}/auth/registrations?status=pending`, {
    headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
  });
  const registration = (
    (await pending.json()) as { registrations: Array<{ id: string; member_id?: string }> }
  ).registrations.find((entry) => entry.member_id === "admin");
  if (!registration) {
    throw new Error("no pending registration for admin");
  }
  const approved = await mock.auth.approveRegistration(registration.id, "seed-admin");
  if (!approved.ok) {
    throw new Error(approved.error.message);
  }
  const res = await fetch(`${baseUrl}/auth/login`, {
    method: "POST",
    headers,
    body: JSON.stringify({ email: "admin@cs.toronto.edu", password: "correcthorse" }),
  });
  return ((await res.json()) as { session_token: string }).session_token;
}

const addRow = (baseUrl: string, headers: Record<string, string>) =>
  fetch(`${baseUrl}/membership/sheet/rows`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body: JSON.stringify({ name: "Ada Lovelace", member_type: "full", email: "ada@lab.co" }),
  });

// The Membership tab's grid Save: one admin click, so it is written now rather than queued.
describe("POST /membership/sheet", () => {
  const ROWS = [["Ada Lovelace", "full", "ada@lab.co", "ada@lab.co"]];
  const save = (baseUrl: string, headers: Record<string, string>) =>
    fetch(`${baseUrl}/membership/sheet`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...headers },
      body: JSON.stringify({
        edits: [{ sheet_row: 2, column: 1, value: "alumni" }],
        expected: { "2:1": "full" },
      }),
    });

  it("writes the edit on the admin's approval instead of queueing it", async () => {
    const { baseUrl, mock, executed } = await startService({ rows: ROWS });
    const token = await adminToken(mock, baseUrl);

    const response = await save(baseUrl, { Authorization: `Bearer ${token}` });

    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      proposal?: { status: string };
      execution?: { status: string };
    };
    expect(body.execution).toEqual({ status: "executed" });
    expect(body.proposal?.status).toBe("executed");
    const write = executed.find((proposal) => proposal.type === "sheet.update_cells");
    expect(write?.approvals.map((approval) => approval.approver_id)).toEqual(["admin"]);
    const pending = mock.service.listPending();
    expect(pending.ok && pending.payload.proposals).toEqual([]);
  });

  it("says why when the connector declines, and leaves nothing claimed as written", async () => {
    const { baseUrl, mock, executed } = await startService({
      rows: ROWS,
      withhold: "sheet writes are switched off",
    });
    const token = await adminToken(mock, baseUrl);

    const body = (await (await save(baseUrl, { Authorization: `Bearer ${token}` })).json()) as {
      proposal?: { status: string };
      execution?: { status: string; reason?: string };
    };

    expect(body.execution).toEqual({
      status: "not_executed",
      reason: "sheet writes are switched off",
    });
    expect(body.proposal?.status).toBe("approved");
    expect(executed).toEqual([]);
  });

  it("refuses the service principal, so the agent cannot write the roster this way", async () => {
    const { baseUrl, mock, executed } = await startService({ rows: ROWS });
    const response = await save(baseUrl, { Authorization: `Bearer ${SERVICE_TOKEN}` });
    expect(response.status).toBe(403);
    expect(executed).toEqual([]);
    const pending = mock.service.listPending();
    expect(pending.ok && pending.payload.proposals).toEqual([]);
  });
});

describe("POST /membership/sheet/rows", () => {
  it("appends, creates and sends, approved by the signed-in admin", async () => {
    const { baseUrl, mock, executed, sent } = await startService();
    const token = await adminToken(mock, baseUrl);

    const response = await addRow(baseUrl, { Authorization: `Bearer ${token}` });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, { status: string }>;
    expect(body.sheet?.status).toBe("done");
    expect(body.member?.status).toBe("done");
    expect(body.onboarding?.status).toBe("done");

    expect(executed.map((proposal) => proposal.type)).toContain("sheet.append_rows");
    expect(sent).toEqual(["ada@lab.co"]);
    const append = executed.find((proposal) => proposal.type === "sheet.append_rows");
    expect(append?.approvals.map((approval) => approval.approver_id)).toEqual(["admin"]);
  });

  // The shared service token names nobody, so it cannot be the approver of record.
  it("refuses the service principal", async () => {
    const { baseUrl, executed } = await startService();
    const response = await addRow(baseUrl, { Authorization: `Bearer ${SERVICE_TOKEN}` });
    expect(response.status).toBe(403);
    expect(executed).toEqual([]);
  });

  it("refuses an anonymous caller", async () => {
    const { baseUrl, executed } = await startService();
    const response = await addRow(baseUrl, {});
    expect(response.status).toBe(401);
    expect(executed).toEqual([]);
  });
});

describe("granting admin through onboarding", () => {
  const post = (url: string, token: string, body: unknown) =>
    fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  const adminRow = ["Eve Admin", "full, admin", "eve@lab.co", "eve@lab.co"];

  async function setup(level: "admin" | "maintainer", rows: string[][] = []) {
    const service = await startService({ level, rows });
    const token = await adminToken(service.mock, service.baseUrl);
    const levelOf = () => service.mock.store.getLabMember("eve-admin")?.privilege_level;
    return { ...service, token, levelOf };
  }

  const addAdmin = (baseUrl: string, token: string) =>
    post(`${baseUrl}/membership/sheet/rows`, token, {
      name: "Eve Admin",
      member_type: "admin",
      email: "eve@lab.co",
    });

  async function approveEnrollment({ baseUrl, mock, token }: Awaited<ReturnType<typeof setup>>) {
    await post(`${baseUrl}/onboarding/sheet-sweep/run`, token, { force: true });
    const pending = mock.service.listPending();
    const enroll = pending.ok
      ? pending.payload.proposals.find((p) => p.type === "lab_member.enroll")
      : undefined;
    if (!enroll) {
      throw new Error("the sweep filed no enrollment");
    }
    const approved = await post(`${baseUrl}/approvals/${enroll.id}/approve`, token, {
      payload_hash: enroll.payload_hash,
    });
    await post(`${baseUrl}/actions/${enroll.id}/execute`, token, {
      dry_run: false,
      idempotency_key: "enroll",
    });
    return approved;
  }

  it("refuses a plain admin's Add row before anything is written", async () => {
    const { baseUrl, token, levelOf, executed } = await setup("admin");
    const res = await addAdmin(baseUrl, token);
    expect(res.status).toBe(403);
    expect(levelOf()).toBeUndefined();
    expect(executed).toEqual([]);
  });

  it("skips an admin-typed sheet row a plain admin onboards", async () => {
    const { baseUrl, token, levelOf } = await setup("admin", [adminRow]);
    const res = await post(`${baseUrl}/membership/sheet/onboard`, token, { sheet_rows: [2] });
    expect(await res.text()).toContain("Only a maintainer");
    expect(levelOf()).toBeUndefined();
  });

  it("refuses a plain admin's approval of an enrollment that grants admin", async () => {
    const context = await setup("admin", [adminRow]);
    const approved = await approveEnrollment(context);
    expect(approved.status).toBe(403);
    expect(context.levelOf()).toBe("external_collaborator");
  });

  it("lets a maintainer grant admin through all three", async () => {
    const added = await setup("maintainer");
    expect((await addAdmin(added.baseUrl, added.token)).status).toBe(200);
    expect(added.levelOf()).toBe("admin");

    const onboarded = await setup("maintainer", [adminRow]);
    await post(`${onboarded.baseUrl}/membership/sheet/onboard`, onboarded.token, {
      sheet_rows: [2],
    });
    expect(onboarded.levelOf()).toBe("admin");

    const enrolled = await setup("maintainer", [adminRow]);
    expect((await approveEnrollment(enrolled)).status).toBe(200);
    expect(enrolled.levelOf()).toBe("admin");
  });
});
