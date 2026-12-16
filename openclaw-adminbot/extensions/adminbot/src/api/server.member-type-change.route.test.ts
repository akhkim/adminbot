// PUT /lab/members/:id with a new Member Type, from the Lab Members tab: the access level moves with
// the type, and the sheet, Slack rooms, Monday meeting and lab calendar follow -- approved by the
// admin who saved, executed on the spot, and silent except for somebody moving into alumni.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminBotLabMemberInput, AdminBotStoredProposal } from "../contracts/actions.js";
import { resolveGroupMeetingEventId } from "../contracts/group-meeting.js";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import type { AdminBotCalendarEvent } from "../workflows/calendar/events.js";
import type { AdminBotOnboardingSender } from "../workflows/onboarding/guide-sender.js";
import { createAdminBotMockService } from "./server.js";
import { applyMemberTypeChange } from "./server.member-type-change.js";

const SERVICE_TOKEN = "test-service-token";
const SERIES = resolveGroupMeetingEventId();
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
  options: { header?: string[]; sheetRows?: string[][]; meeting?: string[] } = {},
) {
  const executed: AdminBotStoredProposal[] = [];
  const mailed: Array<{ email: string; template?: string }> = [];
  const calendarShares: string[] = [];
  const onboardingSender = (async (request: { email: string; template_id?: string }) => {
    mailed.push({ email: request.email, template: request.template_id });
    return { ok: true, payload: { template_id: "alumni", subject: "Hi", body: "Hi" } };
  }) as unknown as AdminBotOnboardingSender;
  const reader = vi.fn(
    async (): Promise<AdminBotCalendarEvent[]> =>
      options.meeting
        ? [
            {
              id: `${SERIES}_20261005T133000Z`,
              summary: "Group meeting",
              start: "2026-10-05T13:30:00Z",
              end: "2026-10-05T14:30:00Z",
              attendees: options.meeting,
            } as AdminBotCalendarEvent,
          ]
        : [],
  );
  const mock = createAdminBotMockService({
    serviceToken: SERVICE_TOKEN,
    calendarInviteRunner: async (email: string) => {
      calendarShares.push(email);
    },
    accountApprovedEmailRunner: async () => {},
    calendarEventsReader: reader,
    executor: {
      execute: async (proposal) => {
        executed.push(proposal);
        return { handled: true };
      },
    },
    onboardingSender,
    memberSheet: {
      spreadsheetId: "sheet-1",
      tab: "Roster",
      read: vi.fn(async () => [options.header ?? HEADER, ...(options.sheetRows ?? [])]),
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
  for (const seed of [
    {
      id: "admin",
      name: "Admin",
      email: "admin@cs.toronto.edu",
      privilege_level: "admin",
      member_type: "full",
    },
    {
      id: "cora",
      name: "Cora Coauthor",
      email: "cora@lab.test",
      slack_user_id: "UCORA",
      privilege_level: "external_collaborator",
      collaborator_subgroup: "coauthor_major",
      member_type: "coauthor-major",
    },
  ] as AdminBotLabMemberInput[]) {
    const saved = mock.service.upsertLabMember(withCompleteProfile(seed));
    if (!saved.ok) {
      throw new Error(saved.error.message);
    }
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    mock,
    executed,
    mailed,
    calendarShares,
  };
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

type ChangeBody = {
  privilege_level: string;
  collaborator_subgroup?: string;
  member_type?: string;
  member_type_change?: {
    privilege_level: { from: string; to: string };
    steps: Array<{ step: string; status: string; target?: string; detail?: string }>;
  };
};

const save = (baseUrl: string, token: string, id: string, body: Record<string, unknown>) =>
  fetch(`${baseUrl}/lab/members/${id}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  });

describe("PUT /lab/members/:id changing Member Type", () => {
  it("moves a coauthor to alumni: access level, sheet, rooms, meeting and the alumni mail", async () => {
    const { baseUrl, mock, executed, mailed } = await startService({
      sheetRows: [["Cora Coauthor", "coauthor-major", "cora@lab.test", ""]],
      meeting: ["admin@cs.toronto.edu", "cora@lab.test"],
    });
    const token = await adminToken(mock, baseUrl);

    const response = await save(baseUrl, token, "cora", {
      member_type: "alumni",
      // The form always resends the current Privilege; unchanged, it must not block the move.
      privilege_level: "external_collaborator",
      collaborator_subgroup: "coauthor_major",
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as ChangeBody;

    expect(body.member_type).toBe("alumni");
    expect(body.collaborator_subgroup).toBe("alumni");
    const steps = body.member_type_change?.steps ?? [];
    // A major coauthor held the lab calendar; alumni do not, and a calendar share is never revoked
    // automatically -- it is reported for somebody to remove by hand.
    expect(steps.find((step) => step.step === "lab_calendar")).toMatchObject({ status: "skipped" });
    expect(
      steps.filter((step) => step.step !== "lab_calendar").every((step) => step.status === "done"),
    ).toBe(true);

    // Every external step ran through the gate, approved by the admin who saved.
    const types = executed.map((proposal) => proposal.type);
    expect(types).toContain("sheet.update_cells");
    expect(types).toContain("slack.remove_from_channel");
    expect(types).toContain("calendar.remove_attendees");
    for (const proposal of executed) {
      expect(proposal.approvals.map((approval) => approval.approver_id)).toEqual(["admin"]);
    }
    const sheet = executed.find((proposal) => proposal.type === "sheet.update_cells");
    expect(JSON.stringify(sheet?.proposed_payload)).toContain("alumni");
    const removal = executed.find((proposal) => proposal.type === "calendar.remove_attendees");
    expect(removal?.proposed_payload.removed_attendees).toEqual(["cora@lab.test"]);
    // The one mail this change sends, through the onboarding sender rather than the executor.
    expect(steps.find((step) => step.step === "guide")?.status).toBe("done");
    expect(mailed.map((entry) => entry.email)).toEqual(["cora@lab.test"]);
    expect(mock.service.listPending().ok && mock.service.listPending().payload).toMatchObject({
      proposals: [],
    });
  });

  it("promotes a coauthor to full with the full-member guide, without leaving the lab's rooms", async () => {
    const { baseUrl, mock, executed, mailed, calendarShares } = await startService({
      sheetRows: [["Cora Coauthor", "coauthor-major", "cora@lab.test", ""]],
      meeting: ["admin@cs.toronto.edu", "cora@lab.test"],
    });
    const token = await adminToken(mock, baseUrl);

    const response = await save(baseUrl, token, "cora", {
      member_type: "full",
      privilege_level: "external_collaborator",
    });
    const body = (await response.json()) as ChangeBody;

    expect(body.privilege_level).toBe("member");
    expect(body.collaborator_subgroup).toBeUndefined();
    expect(executed.map((proposal) => proposal.type)).not.toContain("slack.remove_from_channel");
    // Already on the Monday meeting as a major coauthor, so nothing to do there.
    expect(executed.map((proposal) => proposal.type)).not.toContain("calendar.add_attendees");
    // A major coauthor already holds the lab calendar through the access design's standing-invites
    // row, so becoming full shares nothing new.
    expect(calendarShares.filter((email) => email !== "admin@cs.toronto.edu")).toEqual([]);
    // A new type with a new guide is re-onboarding: the full-member guide goes out on this save.
    expect(mailed).toEqual([{ email: "cora@lab.test", template: "member" }]);
    expect(body.member_type_change?.steps.find((step) => step.step === "guide")).toMatchObject({
      status: "done",
      target: "cora@lab.test",
    });
  });

  it("writes the type back to the PeopleList tab, whose column is headed Membership", async () => {
    // The live roster's headings. The nightly sync reads this column, so a write-back that cannot
    // find it leaves the old type there and the change is undone the next morning.
    const { baseUrl, mock, executed } = await startService({
      header: ["Name", "Email", "Correspondence email", "Membership", "AdminBot ID"],
      sheetRows: [["Cora Coauthor", "cora@lab.test", "", "coauthor-major", "cora"]],
    });
    const token = await adminToken(mock, baseUrl);

    const body = (await (
      await save(baseUrl, token, "cora", { member_type: "full" })
    ).json()) as ChangeBody;

    expect(body.member_type_change?.steps.find((step) => step.step === "sheet")).toMatchObject({
      status: "done",
    });
    const sheet = executed.find((proposal) => proposal.type === "sheet.update_cells");
    expect(JSON.stringify(sheet?.proposed_payload)).toContain("D2");
  });

  it("updates PeopleList activity cells with the membership edit", async () => {
    const { baseUrl, mock, executed } = await startService({
      header: [
        "Name",
        "Email",
        "Membership",
        "Active (1/0)",
        "Status",
        "Membership review",
        "AdminBot ID",
      ],
      sheetRows: [
        [
          "Cora Coauthor",
          "cora@lab.test",
          "alumni, coauthor-major",
          "0",
          "",
          "Review inactive",
          "cora",
        ],
      ],
    });
    const token = await adminToken(mock, baseUrl);

    const body = (await (
      await save(baseUrl, token, "cora", {
        member_type: "full",
        status: "active",
      })
    ).json()) as ChangeBody;
    expect(body.member_type_change?.steps.find((step) => step.step === "sheet")).toMatchObject({
      status: "done",
    });
    const sheet = executed.find((proposal) => proposal.type === "sheet.update_cells");
    const payload = sheet?.proposed_payload as {
      updates: Array<{ range: string; values: string[][] }>;
    };
    expect(
      Object.fromEntries(payload.updates.map((item) => [item.range, item.values[0]?.[0]])),
    ).toEqual({
      "Roster!C2": "full",
      "Roster!D2": "1",
      "Roster!E2": "active",
      "Roster!F2": "Recorded active",
    });
  });

  it("sends nothing when the new type onboards with the same guide", async () => {
    const { baseUrl, mock, mailed } = await startService();
    const token = await adminToken(mock, baseUrl);
    await save(baseUrl, token, "cora", { member_type: "full" });
    expect(mailed).toHaveLength(1);

    // `full` still decides the template, so the alumni tag adds nothing to mail.
    const body = (await (
      await save(baseUrl, token, "cora", { member_type: "full, alumni" })
    ).json()) as ChangeBody;
    expect(body.member_type_change?.steps.some((step) => step.step === "guide")).toBe(false);
    expect(mailed).toHaveLength(1);
  });

  it("moves the member without the guide when the save is silent", async () => {
    const { baseUrl, mock, mailed } = await startService();
    const token = await adminToken(mock, baseUrl);

    const body = (await (
      await save(baseUrl, token, "cora", { member_type: "acquaintance", silent: true })
    ).json()) as ChangeBody & { silent?: unknown };

    expect(body.member_type).toBe("acquaintance");
    expect(body.member_type_change?.steps.some((step) => step.step === "guide")).toBe(false);
    expect(mailed).toEqual([]);
    // The flag steers this one save; it is not stored on the record.
    expect(body.silent).toBeUndefined();
  });

  it("sends the alumni welcome even when the save is silent", async () => {
    const { baseUrl, mock, mailed } = await startService();
    const token = await adminToken(mock, baseUrl);

    const body = (await (
      await save(baseUrl, token, "cora", { member_type: "alumni", silent: true })
    ).json()) as ChangeBody;

    expect(body.member_type).toBe("alumni");
    expect(body.member_type_change?.steps.some((step) => step.step === "guide")).toBe(true);
    expect(mailed).toEqual([{ email: "cora@lab.test", template: "alumni" }]);
  });

  it("sends every template's guide on the admin's save, not only the standard ones", async () => {
    const { baseUrl, mock, mailed } = await startService();
    const token = await adminToken(mock, baseUrl);

    const body = (await (
      await save(baseUrl, token, "cora", { member_type: "coauthor-minor" })
    ).json()) as ChangeBody;

    const guide = body.member_type_change?.steps.find((step) => step.step === "guide");
    expect(guide).toMatchObject({ status: "done", target: "cora@lab.test" });
    expect(mailed).toEqual([{ email: "cora@lab.test", template: "coauthor_minor" }]);
    const pending = mock.service.listPending();
    expect(
      pending.ok &&
        pending.payload.proposals.some((proposal) => proposal.type === "onboarding.send_guide"),
    ).toBe(false);
  });

  it("still queues the guide when no admin is behind the change", async () => {
    const { mock, mailed } = await startService();
    const cora = mock.store.getLabMember("cora");
    expect(cora).toBeDefined();

    // The sheet sweep's shape: the same change with no approver.
    const result = await applyMemberTypeChange(
      { service: mock.service, actor: "sheet-sweep", recordAudit: () => {} },
      cora!,
      { ...cora!, member_type: "coauthor-minor" },
    );

    expect(result.steps.find((step) => step.step === "guide")).toMatchObject({
      status: "queued",
    });
    expect(mailed).toEqual([]);
  });

  it("does not mail a guide the person has already been sent", async () => {
    const { baseUrl, mock, mailed } = await startService();
    const token = await adminToken(mock, baseUrl);
    await save(baseUrl, token, "cora", { member_type: "full" });
    await save(baseUrl, token, "cora", { member_type: "coauthor-major" });
    const back = (await (
      await save(baseUrl, token, "cora", { member_type: "full" })
    ).json()) as ChangeBody;

    expect(back.member_type_change?.steps.find((step) => step.step === "guide")).toMatchObject({
      status: "skipped",
    });
    expect(mailed.filter((entry) => entry.template === "member")).toHaveLength(1);
  });

  it("lets an explicit Privilege in the same save win", async () => {
    const { baseUrl, mock } = await startService();
    const token = await adminToken(mock, baseUrl);

    const explicit = (await (
      await save(baseUrl, token, "cora", { member_type: "full", privilege_level: "trial" })
    ).json()) as ChangeBody;
    expect(explicit.privilege_level).toBe("trial");
  });

  it("grants admin from the admin tag for a maintainer only, and refuses an admin removing their own", async () => {
    const { baseUrl, mock, mailed } = await startService();
    const token = await adminToken(mock, baseUrl);

    const self = await save(baseUrl, token, "admin", { member_type: "alumni" });
    expect(self.status).toBe(409);
    expect(mock.service.getLabMemberView("admin").ok).toBe(true);
    const stillAdmin = mock.service.listLabMembers();
    expect(
      stillAdmin.ok && stillAdmin.payload.members.find((row) => row.id === "admin"),
    ).toMatchObject({ privilege_level: "admin", member_type: "full" });

    // A plain admin cannot hand out admin: that is a maintainer power.
    const refused = await save(baseUrl, token, "cora", { member_type: "full, adminbot-admin" });
    expect(refused.status).toBe(403);
    expect(mock.store.getLabMember("cora")?.privilege_level).toBe("external_collaborator");
    // Neither the refused self-demotion nor the refused grant sends anything.
    expect(mailed).toEqual([]);

    const me = mock.store.getLabMember("admin");
    if (!me) {
      throw new Error("admin missing");
    }
    mock.store.saveLabMember({ ...me, privilege_level: "maintainer" });
    const promoted = (await (
      await save(baseUrl, token, "cora", { member_type: "full, adminbot-admin" })
    ).json()) as ChangeBody;
    expect(promoted.privilege_level).toBe("admin");
    expect(mailed).toEqual([{ email: "cora@lab.test", template: "member" }]);

    // And a maintainer can take it away.
    const demoted = (await (
      await save(baseUrl, token, "cora", { member_type: "full" })
    ).json()) as ChangeBody;
    expect(demoted.privilege_level).toBe("member");
  });

  it("gives a new member the access level their type implies", async () => {
    const { baseUrl, mock } = await startService();
    const token = await adminToken(mock, baseUrl);

    const created = (await (
      await save(baseUrl, token, "newbie", {
        name: "New Person",
        email: "newbie@cs.toronto.edu",
        calendar_email: "newbie@gmail.com",
        member_type: "full",
      })
    ).json()) as ChangeBody;

    expect(created.privilege_level).toBe("member");
    // Every way a record comes into being is enrolled the same way: a full member is owed the lab
    // calendar and the Monday meeting.
    const steps = created.member_type_change?.steps ?? [];
    expect(steps.find((step) => step.step === "lab_calendar")?.status).toBe("done");
    expect(steps.some((step) => step.step === "group_meeting")).toBe(true);
  });

  it("does not share the lab calendar with a departmental login", async () => {
    const { baseUrl, mock } = await startService();
    const token = await adminToken(mock, baseUrl);

    const created = (await (
      await save(baseUrl, token, "nogmail", {
        name: "No Gmail",
        email: "nogmail@cs.toronto.edu",
        member_type: "full",
      })
    ).json()) as ChangeBody;

    // Google would accept the share, but the member could never open the calendar with it.
    expect(
      created.member_type_change?.steps.find((step) => step.step === "lab_calendar"),
    ).toMatchObject({ status: "skipped", detail: "no Gmail or Google Calendar email on file" });
  });

  it("does nothing outside the database when the type did not change", async () => {
    const { baseUrl, mock, executed, mailed } = await startService({
      sheetRows: [["Cora Coauthor", "coauthor-major", "cora@lab.test", ""]],
    });
    const token = await adminToken(mock, baseUrl);

    const body = (await (
      await save(baseUrl, token, "cora", { member_type: "Coauthor-Major ", notes: "hi" })
    ).json()) as ChangeBody;

    expect(body.member_type_change).toBeUndefined();
    expect(executed).toEqual([]);
    expect(mailed).toEqual([]);
  });

  it("refuses a member type change from the service token", async () => {
    const { baseUrl, executed } = await startService();

    const response = await fetch(`${baseUrl}/lab/members/cora`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${SERVICE_TOKEN}` },
      body: JSON.stringify({ member_type: "alumni" }),
    });

    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(executed).toEqual([]);
  });

  it("lists the standing meetings for an admin only", async () => {
    const { baseUrl, mock } = await startService({ meeting: ["cora@lab.test"] });
    const token = await adminToken(mock, baseUrl);

    const listed = await fetch(`${baseUrl}/lab/meetings`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(listed.status).toBe(200);
    const body = (await listed.json()) as { meetings: Array<Record<string, unknown>> };
    // Only what the Meetings checkboxes read: no classification, no folded event ids.
    expect(body.meetings).toEqual([
      { id: SERIES, title: expect.any(String), attendees: ["cora@lab.test"] },
    ]);

    const service = await fetch(`${baseUrl}/lab/meetings`, {
      headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
    });
    expect(service.status).toBe(403);
  });

  it.each([
    { memberType: "alumni", allowed: false },
    { memberType: "full, alumni", allowed: true },
  ])(
    "enforces calendar eligibility for a Meetings checkbox with $memberType",
    async ({ memberType, allowed }) => {
      const { baseUrl, mock, executed } = await startService({
        sheetRows: [["Cora Coauthor", "coauthor-major", "cora@lab.test", ""]],
        meeting: ["admin@cs.toronto.edu"],
      });
      const token = await adminToken(mock, baseUrl);

      // An explicit meeting selection cannot bypass eligibility. Full alumni remain eligible.
      const response = await save(baseUrl, token, "cora", {
        member_type: memberType,
        meetings: [SERIES],
      });
      const body = (await response.json()) as ChangeBody & {
        meeting_changes?: Array<{ step: string; status: string }>;
        meetings?: unknown;
      };

      expect(body.meetings).toBeUndefined();
      expect(body.meeting_changes).toEqual([
        expect.objectContaining({
          step: "meeting",
          status: allowed ? "done" : "failed",
          ...(!allowed
            ? {
                detail:
                  "Known lab members invited to the lab calendar must be full members or major coauthors",
              }
            : {}),
        }),
      ]);
      const types = executed.map((proposal) => proposal.type);
      expect(types.includes("calendar.add_attendees")).toBe(allowed);
      expect(types).not.toContain("calendar.remove_attendees");
      const stored = mock.service.listLabMembers();
      expect(
        stored.ok && stored.payload.members.find((row) => row.id === "cora"),
      ).not.toHaveProperty("meetings");
    },
  );
});

describe("new member creation", () => {
  it("generates unique IDs, defaults joined month, and preserves explicit dates and custom profile text", async () => {
    const { mock, baseUrl } = await startService();
    const token = await adminToken(mock, baseUrl);
    const create = async (body: object) =>
      fetch(`${baseUrl}/lab/members`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    const first = await create({
      name: "Alex Smith",
      email: "one@example.test",
      location: "Zürich",
      affiliation: "U of T",
    });
    expect(first.status).toBe(200);
    const one = await first.json();
    expect(one).toMatchObject({
      id: "alex-smith",
      location: "Zurich",
      affiliation: "University of Toronto",
      joined_month: new Date().toISOString().slice(0, 7),
    });
    const second = await create({
      name: "Alex Smith",
      email: "two@example.test",
      joined_month: "2025-01",
      affiliation: "Custom Institute",
    });
    expect(await second.json()).toMatchObject({
      id: `alex-smith-${new Date().getUTCFullYear()}`,
      joined_month: "2025-01",
      affiliation: "Custom Institute",
    });
    const duplicate = await create({ name: "Changed Name", email: "ONE@example.test" });
    expect(duplicate.status).toBe(409);
    const taken = await create({ id: "alex-smith", name: "Someone Else" });
    expect(taken.status).toBe(409);
    const roster = mock.service.listLabMembers();
    expect(
      roster.ok && roster.payload.members.find((member) => member.id === "alex-smith"),
    ).toMatchObject({ name: "Alex Smith" });
    const missing = await create({});
    expect(missing.status).toBe(409);
  });
  it("denies shared-service and non-admin sessions without creating a record", async () => {
    const { mock, baseUrl } = await startService();
    const token = await adminToken(mock, baseUrl);
    const headers = { "Content-Type": "application/json" };
    const request = (authorization?: string) =>
      fetch(`${baseUrl}/lab/members`, {
        method: "POST",
        headers: {
          ...headers,
          ...(authorization ? { Authorization: `Bearer ${authorization}` } : {}),
        },
        body: JSON.stringify({ name: "Denied Member" }),
      });
    expect((await request()).status).toBe(401);
    expect((await request(SERVICE_TOKEN)).status).toBe(403);
    mock.service.upsertLabMember(
      withCompleteProfile({ id: "admin", name: "Admin", privilege_level: "member" }),
    );
    expect((await request(token)).status).toBe(403);
    const roster = mock.service.listLabMembers();
    expect(
      roster.ok && roster.payload.members.some((member) => member.id === "denied-member"),
    ).toBe(false);
  });
  it("enrolls a new full member through the existing typed calendar path and exposes admin-only guide status", async () => {
    const { mock, baseUrl, executed } = await startService({ meeting: ["admin@cs.toronto.edu"] });
    const token = await adminToken(mock, baseUrl);
    const headers = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
    const response = await fetch(`${baseUrl}/lab/members`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        name: "New Full Member",
        email: "new@example.test",
        member_type: "full",
      }),
    });
    expect(response.status).toBe(200);
    expect(executed.some((proposal) => proposal.type === "calendar.add_attendees")).toBe(true);
    const url = `${baseUrl}/lab/members/new-full-member/onboarding/guide`;
    expect(
      (await fetch(url, { headers: { Authorization: `Bearer ${SERVICE_TOKEN}` } })).status,
    ).toBe(403);
    expect(await (await fetch(url, { headers })).json()).toMatchObject({ status: "not_queued" });
    const queued = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ slack_project_channels: ["#theme-causality"] }),
    });
    expect(queued.status).toBe(200);
    const result = await queued.json();
    expect(result).toMatchObject({ status: "done", template_id: "member" });
    expect(mock.service.getProposal(result.proposal_id)?.proposed_payload).toMatchObject({
      slack_project_channels: ["#theme-causality"],
    });
    expect(mock.service.getProposal(result.proposal_id)?.status).toBe("executed");
    const invalid = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ slack_project_channels: [123] }),
    });
    expect(invalid.status).toBe(400);
  });
});
