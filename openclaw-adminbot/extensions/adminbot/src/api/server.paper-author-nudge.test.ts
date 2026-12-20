// POST /papers/{paper_id}/nudge over HTTP: who may call it, and that a call without
// `dry_run: false` is a preview. The live path is in service.paper-author-nudge.test.ts with its
// sends mocked; nothing here sends.
import { afterEach, describe, expect, it } from "vitest";
import type { AdminBotLabMemberInput } from "../contracts/actions.js";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import { createAdminBotMockService } from "./server.js";

type Mock = ReturnType<typeof createAdminBotMockService>;
const SERVICE_TOKEN = "paper-nudge-service-token";
const running: Mock[] = [];

afterEach(async () => {
  for (const mock of running.splice(0)) {
    await new Promise<void>((resolve) => {
      mock.server.close(() => resolve());
    });
    mock.close();
  }
});

const MEMBERS = [
  { id: "admin", name: "Ada Admin", email: "admin@lab.test", privilege_level: "admin" },
  { id: "maint", name: "Max Maintainer", email: "maint@lab.test", privilege_level: "maintainer" },
  { id: "jazmin-diaz", name: "Jazmin Diaz", email: "jazmin@lab.test", privilege_level: "member" },
  { id: "member", name: "Mina Member", email: "member@lab.test", privilege_level: "member" },
] as const;

async function startLab(options: { incompleteProfile?: string } = {}) {
  const mock = createAdminBotMockService({ serviceToken: SERVICE_TOKEN });
  running.push(mock);
  await new Promise<void>((resolve) => {
    mock.server.listen(0, "127.0.0.1", resolve);
  });
  const { port } = mock.server.address() as { port: number };
  const baseUrl = `http://127.0.0.1:${port}`;
  for (const member of MEMBERS) {
    const saved = mock.service.upsertLabMember(
      member.id === options.incompleteProfile
        ? ({ ...member } as AdminBotLabMemberInput)
        : withCompleteProfile({ ...member } as AdminBotLabMemberInput),
    );
    if (!saved.ok) {
      throw new Error(saved.error.message);
    }
  }
  const paper = mock.service.upsertPaper({
    id: "paper-1",
    title: "Reliable Research Agents",
    authors: ["Mina Member", "Ada Admin"],
    current_step: "submission",
    venue: "ICLR 2027",
  });
  if (!paper.ok) {
    throw new Error(paper.error.message);
  }
  return { mock, baseUrl };
}

async function signIn(mock: Mock, baseUrl: string, memberId: (typeof MEMBERS)[number]["id"]) {
  const email = MEMBERS.find((member) => member.id === memberId)!.email;
  await fetch(`${baseUrl}/auth/claim`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ member_id: memberId, email, password: "correcthorse" }),
  });
  const registration = (await mock.auth.listRegistrations("pending")).find(
    (entry) => entry.member_id === memberId,
  );
  const approved = await mock.auth.approveRegistration(registration!.id, "test-admin");
  if (!approved.ok) {
    throw new Error(approved.error.message);
  }
  const login = await fetch(`${baseUrl}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "correcthorse" }),
  });
  const token = ((await login.json()) as { session_token: string }).session_token;
  const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
  return (method: string, path: string, body?: unknown) =>
    fetch(`${baseUrl}${path}`, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
}

describe("POST /papers/{paper_id}/nudge", () => {
  it("validates all_eligible and previews without a send", async () => {
    const { mock, baseUrl } = await startLab();
    const call = await signIn(mock, baseUrl, "maint");
    const path = "/papers/paper-1/nudge";
    for (const options of [
      { all_eligible: "false" },
      { all_eligible: true, through_position: 3 },
    ]) {
      expect((await call("POST", path, { message: "x", ...options })).status).toBe(400);
    }
    const response = await call("POST", path, { message: "x", all_eligible: true });
    expect(await response.json()).toMatchObject({ dry_run: true });
  });

  it("previews for a maintainer and sends nothing", async () => {
    const { mock, baseUrl } = await startLab();
    const call = await signIn(mock, baseUrl, "maint");
    const response = await call("POST", "/papers/paper-1/nudge", {
      message: "Please add the slides.",
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { dry_run: boolean; plan: { mode: string } };
    expect(body.dry_run).toBe(true);
    expect(body.plan.mode).not.toBe("none");
    expect(mock.service.listAuditEvents().map((event) => event.type)).not.toContain(
      "member_nudge.sent",
    );
  });

  it("is refused to admins and members: only maintainers hold the CLI's messaging tools", async () => {
    const { mock, baseUrl } = await startLab();
    for (const who of ["admin", "member"] as const) {
      const call = await signIn(mock, baseUrl, who);
      const response = await call("POST", "/papers/paper-1/nudge", {
        message: "x",
        all_eligible: true,
        dry_run: false,
      });
      expect(response.status).toBe(403);
    }
  });
});
