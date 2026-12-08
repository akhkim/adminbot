// Practice mode, HTTP gate: a practising member's writes stop before any handler runs, are logged as
// "practice — not sent" with the would-be request, and nothing is stored. Reads still work, other
// members are untouched, and the switch obeys who may flip it.
import { afterEach, describe, expect, it } from "vitest";
import type { AdminBotLabMemberInput } from "../contracts/actions.js";
import { COMPLETE_PROFILE, withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import { PRACTICE_NOT_SENT_CODE, PRACTICE_NOT_SENT_REASON } from "../kernel/practice-mode.js";
import { createAdminBotMockService } from "./server.js";

type Mock = ReturnType<typeof createAdminBotMockService>;
const SERVICE_TOKEN = "practice-service-token";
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
    authors: ["Mina Member"],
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

const SHARING_DRAFT = {
  description: "Review synthetic agent traces",
  tags: ["QA"],
  members_needed: 2,
  hours_per_week: 3,
  timeline: "September",
};

describe("practice mode over HTTP", () => {
  it("runs the whole practice flow: admin on, blocked send with payload, self off, admin lock", async () => {
    const { mock, baseUrl } = await startLab();
    const admin = await signIn(mock, baseUrl, "admin");
    const jazmin = await signIn(mock, baseUrl, "jazmin-diaz");

    // Admin turns practice on for Jazmin.
    const on = await admin("PUT", "/lab/members/jazmin-diaz/practice", { enabled: true });
    expect(on.status).toBe(200);
    expect(await on.json()).toMatchObject({ enabled: true, allow_self_toggle: true });
    const accounts = (await (await admin("GET", "/lab/practice-accounts")).json()) as {
      accounts: Array<{ member_id: string; enabled: boolean }>;
    };
    expect(accounts.accounts).toEqual([
      expect.objectContaining({ member_id: "jazmin-diaz", enabled: true }),
    ]);

    // She sees it on her own account, with the checklist not yet done.
    const mine = (await (await jazmin("GET", "/me/practice")).json()) as {
      enabled: boolean;
      can_toggle: boolean;
      checklist: Array<{ id: string; done: boolean }>;
    };
    expect(mine).toMatchObject({ enabled: true, can_toggle: true });
    expect(mine.checklist.every((item) => !item.done)).toBe(true);

    // A mass email is stopped, shown back with recipients, subject and body, and nothing is queued.
    const auditBefore = mock.store.listAuditEvents().length;
    const sent = await jazmin("POST", "/nudges/send", {
      channel: "email",
      recipient_member_ids: ["admin", "member"],
      subject: "Lab dinner",
      message: "Dinner on Friday at 7.",
    });
    expect(sent.status).toBe(409);
    const blocked = (await sent.json()) as {
      error: { code: string; message: string };
      practice: { would_send: { recipients: string[]; recipient_count: number; subject: string; body: string }; checklist_item: string };
    };
    expect(blocked.error).toEqual({
      code: PRACTICE_NOT_SENT_CODE,
      message: "Not sent (practice). This is what would have gone to 2 people.",
    });
    expect(blocked.practice.checklist_item).toBe("mass_email");
    expect(blocked.practice.would_send).toMatchObject({
      recipients: ["Ada Admin <admin@lab.test>", "Mina Member <member@lab.test>"],
      recipient_count: 2,
      subject: "Lab dinner",
      body: "Dinner on Friday at 7.",
    });
    const newAudit = mock.store.listAuditEvents().slice(auditBefore);
    expect(newAudit.map((event) => event.type)).toEqual(["practice.blocked"]);
    expect(newAudit[0]).toMatchObject({
      actor: "jazmin-diaz",
      details: { reason: PRACTICE_NOT_SENT_REASON, checklist_item: "mass_email" },
    });

    // The log and the checklist show it.
    const after = (await (await jazmin("GET", "/me/practice")).json()) as {
      checklist: Array<{ id: string; done: boolean }>;
      log: Array<{ type: string; details: { path: string } }>;
    };
    expect(after.checklist.find((item) => item.id === "mass_email")?.done).toBe(true);
    expect(after.log).toHaveLength(1);
    expect(after.log[0]).toMatchObject({ type: "practice.blocked", details: { path: "/nudges/send" } });

    // She turns it off herself (the switch is on the passthrough list) ...
    const off = await jazmin("PUT", "/me/practice", { enabled: false });
    expect(off.status).toBe(200);
    expect(mock.service.isPracticing("jazmin-diaz")).toBe(false);

    // ... and the admin locks the switch and turns it back on: she can no longer flip it.
    await admin("PUT", "/lab/members/jazmin-diaz/practice", {
      enabled: true,
      allow_self_toggle: false,
    });
    const refused = await jazmin("PUT", "/me/practice", { enabled: false });
    expect(refused.status).toBe(403);
    expect(mock.service.isPracticing("jazmin-diaz")).toBe(true);
    expect(((await (await jazmin("GET", "/me/practice")).json()) as { can_toggle: boolean }).can_toggle).toBe(false);
  });

  it("fails closed: any write is stopped, even on a route that sends nothing", async () => {
    const { mock, baseUrl } = await startLab();
    const jazmin = await signIn(mock, baseUrl, "jazmin-diaz");
    const mina = await signIn(mock, baseUrl, "member");
    mock.service.setPracticeAccount("jazmin-diaz", { enabled: true }, "admin");

    // Reads work as usual.
    expect((await jazmin("GET", "/lab-sharing")).status).toBe(200);

    // A plain local write is not applied and leaves only the audit row.
    const save = await jazmin("PUT", "/lab-sharing/requests/paper-1", SHARING_DRAFT);
    expect(save.status).toBe(409);
    expect(((await save.json()) as { error: { code: string } }).error.code).toBe(PRACTICE_NOT_SENT_CODE);
    expect(mock.store.listHelpRequests()).toHaveLength(0);

    // A member edit is stopped and ticks its checklist item.
    const edit = await jazmin("PUT", "/lab/members/member", { name: "Renamed" });
    expect(edit.status).toBe(409);
    expect(mock.store.getLabMember("member")?.name).toBe("Mina Member");

    // The page's own background write is refused and audited, but kept out of her practice log.
    const background = await jazmin("POST", "/profile/location-permission", { state: "granted" });
    expect(background.status).toBe(409);
    expect(((await background.json()) as { practice: { background?: boolean } }).practice.background).toBe(true);
    const shown = (await (await jazmin("GET", "/me/practice")).json()) as {
      log: Array<{ details: { path: string } }>;
    };
    expect(shown.log.map((event) => event.details.path)).not.toContain("/profile/location-permission");

    // A path no route serves is still a 404, not a practice row.
    expect((await jazmin("POST", "/no-such-route", {})).status).toBe(404);

    // Another member's identical write goes through.
    expect((await mina("PUT", "/lab-sharing/requests/paper-1", SHARING_DRAFT)).status).toBe(200);
    expect(mock.store.listHelpRequests()).toHaveLength(1);

    const log = mock.service.practiceLog("jazmin-diaz");
    expect(log.map((event) => event.details?.path)).toEqual([
      "/profile/location-permission",
      "/lab/members/member",
      "/lab-sharing/requests/paper-1",
    ]);
    expect(log[0]?.details?.background).toBe(true);
    expect(log[1]?.details?.checklist_item).toBe("member_edit");
    expect(mock.service.practiceLog("member")).toHaveLength(0);
  });

  it("a new member on the profile form still sees practice and can complete their own profile", async () => {
    // First day: her row has no profile answers yet.
    const { mock, baseUrl } = await startLab({ incompleteProfile: "jazmin-diaz" });
    const jazmin = await signIn(mock, baseUrl, "jazmin-diaz");
    mock.service.setPracticeAccount("jazmin-diaz", { enabled: true }, "admin");

    // The banner's data and the switch get past the profile gate.
    const mine = await jazmin("GET", "/me/practice");
    expect(mine.status).toBe(200);
    expect(((await mine.json()) as { enabled: boolean }).enabled).toBe(true);
    // Everything else still waits for the profile.
    expect((await jazmin("GET", "/lab-sharing")).status).toBe(403);

    // Completing her own profile is real onboarding data, so it is saved even while practising.
    const { id: _id, name: _name, email: _email, privilege_level: _level, ...answers } = COMPLETE_PROFILE;
    const completed = await jazmin("PUT", "/lab/members/jazmin-diaz", {
      ...answers,
      calendar_email: "jazmin@lab.test",
      correspondence_email: "jazmin@lab.test",
    });
    expect(completed.status).toBe(200);
    expect(mock.store.getLabMember("jazmin-diaz")?.location).toBe("Toronto");
    expect(mock.service.practiceLog("jazmin-diaz")).toHaveLength(0);

    // Once complete, editing it again is a practice write like any other.
    const edited = await jazmin("PUT", "/lab/members/jazmin-diaz", { location: "Zurich" });
    expect(edited.status).toBe(409);
    expect(mock.store.getLabMember("jazmin-diaz")?.location).toBe("Toronto");
  });

  it("lets only an admin session switch practice for somebody else", async () => {
    const { mock, baseUrl } = await startLab();
    const mina = await signIn(mock, baseUrl, "member");
    expect(
      (await mina("PUT", "/lab/members/jazmin-diaz/practice", { enabled: true })).status,
    ).toBe(403);
    const service = await fetch(`${baseUrl}/lab/members/jazmin-diaz/practice`, {
      method: "PUT",
      headers: { Authorization: `Bearer ${SERVICE_TOKEN}`, "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: true }),
    });
    expect(service.status).toBeGreaterThanOrEqual(400);
    expect(mock.service.isPracticing("jazmin-diaz")).toBe(false);
  });
});
