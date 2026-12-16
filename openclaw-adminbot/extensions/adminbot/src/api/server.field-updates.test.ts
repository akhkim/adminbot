import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminBotLabMemberInput } from "../contracts/actions.js";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import type { ParsedFieldUpdate } from "../workflows/field-updates/parse.js";
import { createAdminBotMockService } from "./server.js";

const SERVICE_TOKEN = "test-service-token";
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

/** The fake model: each test says what the sentence "means". */
function fakeParser(answers: Record<string, ParsedFieldUpdate>) {
  return vi.fn(async (text: string, _signal?: AbortSignal, _known?: unknown) => {
    const answer = answers[text];
    if (!answer) {
      throw new Error("model unavailable");
    }
    return answer;
  });
}

const ANSWERS: Record<string, ParsedFieldUpdate> = {
  "Ada is now on leave and her github is github.com/ada-example": {
    subject_kind: "member",
    subject: "Ada",
    changes: [
      { field: "status", op: "set", value: "on leave" },
      { field: "github", op: "set", value: "github.com/ada-example" },
    ],
    unclear: [],
  },
  "set Ada's personal circumstances to moving house": {
    subject_kind: "member",
    subject: "Ada Example",
    changes: [{ field: "personal_circumstances", op: "set", value: "moving house" }],
    unclear: [],
  },
  "move Ada's email to new@example.com": {
    subject_kind: "member",
    subject: "Ada Example",
    changes: [{ field: "email", op: "set", value: "new@example.com" }],
    unclear: [],
  },
  "set Ada's shoe size to 9": {
    subject_kind: "member",
    subject: "Ada",
    changes: [{ field: "shoe_size", op: "set", value: "9" }],
    unclear: [],
  },
  "set Example's hours to 10": {
    subject_kind: "member",
    subject: "Example",
    changes: [{ field: "hours_per_week", op: "set", value: "10" }],
    unclear: [],
  },
  "the transport paper is now accepted at ICLR 2027": {
    subject_kind: "paper",
    subject: "transport",
    changes: [
      { field: "venue_decision", op: "set", value: "accept" },
      { field: "accepted_venue", op: "set", value: "ICLR" },
      { field: "accepted_year", op: "set", value: "2027" },
    ],
    unclear: [],
  },
  "what time is lab meeting": {
    subject_kind: "member",
    subject: "",
    changes: [],
    unclear: ["not a change"],
  },
};

async function startService() {
  const parseFieldUpdate = fakeParser(ANSWERS);
  const mock = createAdminBotMockService({ serviceToken: SERVICE_TOKEN, parseFieldUpdate });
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
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const seed = (input: AdminBotLabMemberInput) => {
    const result = mock.service.upsertLabMember(withCompleteProfile(input));
    if (!result.ok) {
      throw new Error(result.error.message);
    }
  };
  seed({
    id: "admin",
    name: "Admin Example",
    email: "admin@example.com",
    privilege_level: "admin",
    slack_user_id: "UADMIN",
  });
  seed({
    id: "admin2",
    name: "Second Admin",
    email: "admin2@example.com",
    privilege_level: "admin",
  });
  seed({
    id: "ada",
    name: "Ada Example",
    email: "ada@example.com",
    privilege_level: "member",
    status: "active",
    slack_user_id: "UADA",
  });
  seed({ id: "bob", name: "Bob Example", email: "bob@example.com", privilege_level: "member" });
  const paper = mock.service.upsertPaper({
    id: "optimal-transport",
    title: "Optimal Transport for Everything",
    authors: ["Ada"],
    current_step: "overleaf_writing",
  });
  expect(paper.ok).toBe(true);
  const adminToken = await memberToken(mock, baseUrl, "admin", "admin@example.com");
  const admin2Token = await memberToken(mock, baseUrl, "admin2", "admin2@example.com");
  const bobToken = await memberToken(mock, baseUrl, "bob", "bob@example.com");
  const call = (path: string, body: unknown, token = adminToken) =>
    fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  return { mock, call, parseFieldUpdate, admin2Token, bobToken };
}

async function memberToken(
  mock: ReturnType<typeof createAdminBotMockService>,
  baseUrl: string,
  memberId: string,
  email: string,
): Promise<string> {
  await fetch(`${baseUrl}/auth/claim`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ member_id: memberId, email, password: "correcthorse" }),
  });
  const pending = await fetch(`${baseUrl}/auth/registrations?status=pending`, {
    headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
  });
  const registration = (
    (await pending.json()) as { registrations: Array<{ id: string; member_id?: string }> }
  ).registrations.find((entry) => entry.member_id === memberId);
  if (!registration) {
    throw new Error(`no pending registration for ${memberId}`);
  }
  const approved = await mock.auth.approveRegistration(registration.id, "seed-admin");
  if (!approved.ok) {
    throw new Error(approved.error.message);
  }
  const res = await fetch(`${baseUrl}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password: "correcthorse" }),
  });
  return ((await res.json()) as { session_token: string }).session_token;
}

type Planned = {
  status: string;
  plan_id: string;
  subject: { id: string; label: string };
  diff: Array<{ field: string; before: string; after: string; confidential: boolean }>;
  problems: string[];
  candidates?: Array<{ id: string; label: string }>;
};

function upsertsOf(mock: ReturnType<typeof createAdminBotMockService>, memberId: string) {
  return mock.store
    .listAuditEvents()
    .filter(
      (event) =>
        event.type === "lab_member.upserted" &&
        (event.details as { member_id?: string } | undefined)?.member_id === memberId,
    );
}

describe("plain-language field updates (web)", () => {
  it("shows a diff and writes nothing until the admin applies it", async () => {
    const { mock, call } = await startService();
    const auditBefore = upsertsOf(mock, "ada").length;
    const res = await call("/field-updates/plan", {
      text: "Ada is now on leave and her github is github.com/ada-example",
    });
    expect(res.status).toBe(200);
    const plan = (await res.json()) as Planned;
    expect(plan.status).toBe("planned");
    expect(plan.subject).toMatchObject({ id: "ada", label: "Ada Example" });
    expect(plan.diff.map((row) => [row.field, row.before, row.after])).toEqual([
      ["status", "active", "on_leave"],
      ["github_url", "https://github.com/example", "https://github.com/ada-example"],
    ]);
    // The plan alone changed nothing.
    expect(mock.store.getLabMember("ada")?.status).toBe("active");
    expect(upsertsOf(mock, "ada")).toHaveLength(auditBefore);

    const applied = await call("/field-updates/apply", { plan_id: plan.plan_id });
    expect(applied.status).toBe(200);
    const saved = mock.store.getLabMember("ada");
    expect(saved?.status).toBe("on_leave");
    expect(saved?.github_url).toBe("https://github.com/ada-example");
    // The same audit row a form save writes, credited to the admin who confirmed.
    const audit = upsertsOf(mock, "ada");
    expect(audit.length).toBe(auditBefore + 1);
    expect(audit.at(-1)?.actor).toBe("admin");

    // Single use.
    expect((await call("/field-updates/apply", { plan_id: plan.plan_id })).status).toBe(404);
  });

  it("refuses to apply when a planned field changed in the meantime", async () => {
    const { mock, call } = await startService();
    const plan = (await (
      await call("/field-updates/plan", {
        text: "Ada is now on leave and her github is github.com/ada-example",
      })
    ).json()) as Planned;
    mock.service.upsertLabMember({ id: "ada", name: "Ada Example", status: "part_time" });
    const res = await call("/field-updates/apply", { plan_id: plan.plan_id });
    expect(res.status).toBe(409);
    expect(mock.store.getLabMember("ada")?.status).toBe("part_time");
    expect(mock.store.getLabMember("ada")?.github_url).toBe("https://github.com/example");
  });

  it("does not let another admin apply the plan", async () => {
    const { mock, call, admin2Token } = await startService();
    const plan = (await (
      await call("/field-updates/plan", {
        text: "Ada is now on leave and her github is github.com/ada-example",
      })
    ).json()) as Planned;
    const res = await call("/field-updates/apply", { plan_id: plan.plan_id }, admin2Token);
    expect(res.status).toBe(404);
    expect(mock.store.getLabMember("ada")?.status).toBe("active");
  });

  it("is admin-only", async () => {
    const { call, bobToken, parseFieldUpdate } = await startService();
    const res = await call(
      "/field-updates/plan",
      { text: "Ada is now on leave and her github is github.com/ada-example" },
      bobToken,
    );
    expect(res.status).toBe(403);
    // The sentence never reached the model.
    expect(parseFieldUpdate).not.toHaveBeenCalled();
  });

  it("reports a field outside the catalog instead of writing it", async () => {
    const { call } = await startService();
    const plan = (await (
      await call("/field-updates/plan", { text: "set Ada's shoe size to 9" })
    ).json()) as Planned;
    expect(plan.status).toBe("no_changes");
    expect(plan.problems.join(" ")).toContain("shoe_size");
  });

  it("hides confidential values in the diff", async () => {
    const { mock, call } = await startService();
    const plan = (await (
      await call("/field-updates/plan", {
        text: "set Ada's personal circumstances to moving house",
      })
    ).json()) as Planned;
    expect(plan.diff).toEqual([
      expect.objectContaining({
        field: "personal_circumstances",
        before: "(empty)",
        after: "(hidden)",
        confidential: true,
      }),
    ]);
    expect(JSON.stringify(plan)).not.toContain("moving house");
    await call("/field-updates/apply", { plan_id: plan.plan_id });
    expect(mock.store.getLabMember("ada")?.personal_circumstances).toBe("moving house");
  });

  it("asks which person when the name matches several, then plans for the one picked", async () => {
    const { call, parseFieldUpdate } = await startService();
    const first = (await (
      await call("/field-updates/plan", { text: "set Example's hours to 10" })
    ).json()) as Planned;
    expect(first.status).toBe("choose_subject");
    expect(first.candidates?.map((candidate) => candidate.id).toSorted()).toEqual([
      "ada",
      "admin",
      "bob",
    ]);
    const picked = (await (
      await call("/field-updates/plan", {
        text: "set Example's hours to 10",
        subject_kind: "member",
        subject_id: "bob",
      })
    ).json()) as Planned;
    expect(picked.status).toBe("planned");
    expect(picked.subject.id).toBe("bob");
    // The parser is told the record is already chosen, so it does not ask which one.
    expect(parseFieldUpdate.mock.calls.at(-1)?.[2]).toEqual({
      kind: "member",
      label: expect.stringContaining("Example"),
    });
  });

  it("updates a paper through the paper save", async () => {
    const { mock, call } = await startService();
    const plan = (await (
      await call("/field-updates/plan", {
        text: "the transport paper is now accepted at ICLR 2027",
      })
    ).json()) as Planned;
    expect(plan.status).toBe("planned");
    expect(plan.subject.id).toBe("optimal-transport");
    expect(mock.store.getPaper("optimal-transport")?.venue_decision ?? "pending").toBe("pending");
    const res = await call("/field-updates/apply", { plan_id: plan.plan_id });
    expect(res.status).toBe(200);
    const paper = mock.store.getPaper("optimal-transport");
    expect(paper).toMatchObject({
      venue_decision: "accept",
      accepted_venue: "ICLR",
      accepted_year: 2027,
      title: "Optimal Transport for Everything",
    });
  });

  it("answers 503 when the local model is unavailable", async () => {
    const { call } = await startService();
    expect(
      (await call("/field-updates/plan", { text: "something the fake cannot read" })).status,
    ).toBe(503);
  });
});

describe("plain-language field updates (Slack DM)", () => {
  const slack = (
    call: Awaited<ReturnType<typeof startService>>["call"],
    slackUserId: string,
    text: string,
  ) =>
    call("/field-updates/slack", { slack_user_id: slackUserId, text }, SERVICE_TOKEN).then(
      async (res) => ({
        status: res.status,
        body: (await res.json()) as { matched: boolean; reply?: string },
      }),
    );

  it("takes a maintainer's DM, but without the maintainer-only edits", async () => {
    const { mock, call } = await startService();
    mock.service.upsertLabMember({
      id: "admin",
      name: "Admin Example",
      privilege_level: "maintainer",
    });
    const planned = await slack(call, "UADMIN", "move Ada's email to new@example.com");
    expect(planned.body.matched).toBe(true);
    const done = await slack(call, "UADMIN", "yes");
    expect(done.body.reply).toContain("Only a maintainer can change another member's email");
    expect(mock.store.getLabMember("ada")?.email).toBe("ada@example.com");
  });

  it("answers with the diff, and applies only on yes", async () => {
    const { mock, call } = await startService();
    const planned = await slack(
      call,
      "UADMIN",
      "Ada is now on leave and her github is github.com/ada-example",
    );
    expect(planned.body.matched).toBe(true);
    expect(planned.body.reply).toContain("Status: active → on_leave");
    expect(planned.body.reply).toContain("Reply *yes*");
    expect(mock.store.getLabMember("ada")?.status).toBe("active");

    const done = await slack(call, "UADMIN", "yes");
    expect(done.body).toMatchObject({ matched: true });
    expect(done.body.reply).toContain("Done");
    expect(mock.store.getLabMember("ada")?.status).toBe("on_leave");
    expect(upsertsOf(mock, "ada").at(-1)?.actor).toBe("admin");

    // Nothing pending any more: a second yes is the agent's business.
    expect((await slack(call, "UADMIN", "yes")).body.matched).toBe(false);
  });

  it("cancels on no", async () => {
    const { mock, call } = await startService();
    await slack(call, "UADMIN", "Ada is now on leave and her github is github.com/ada-example");
    const cancelled = await slack(call, "UADMIN", "no");
    expect(cancelled.body.reply).toContain("Cancelled");
    expect(mock.store.getLabMember("ada")?.status).toBe("active");
  });

  it("ignores members who are not admins and ordinary questions", async () => {
    const { mock, call, parseFieldUpdate } = await startService();
    const fromMember = await slack(
      call,
      "UADA",
      "Ada is now on leave and her github is github.com/ada-example",
    );
    expect(fromMember.body.matched).toBe(false);
    expect(parseFieldUpdate).not.toHaveBeenCalled();
    expect((await slack(call, "UADMIN", "what time is lab meeting")).body.matched).toBe(false);
    expect(parseFieldUpdate).not.toHaveBeenCalled();
    expect(mock.store.getLabMember("ada")?.status).toBe("active");
  });

  it("is for the plugin's service token only", async () => {
    const { call } = await startService();
    const res = await call("/field-updates/slack", { slack_user_id: "UADMIN", text: "yes" });
    expect(res.status).toBe(403);
  });
});
