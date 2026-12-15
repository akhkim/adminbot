// DELETE /lab/members/:id end to end: the sign-in-credential refusal and its deliberate `force`
// (body or `?force=true`, which is what the generated CLI sends), and the roster tab row that has
// to go with the record so the nightly roster sync does not read the person back in.
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminBotLabMemberInput, AdminBotStoredProposal } from "../contracts/actions.js";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
import { createAdminBotMockService } from "./server.js";

const SERVICE_TOKEN = "test-service-token";
const HEADER = ["Name", "Member Type", "Email", "AdminBot ID"];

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

const jsonHeaders = (extra: Record<string, string> = {}) => ({
  "Content-Type": "application/json",
  ...extra,
});

async function lab(options: { sheetRows?: string[][]; gid?: number | null } = {}) {
  const executed: AdminBotStoredProposal[] = [];
  const mock = createAdminBotMockService({
    serviceToken: SERVICE_TOKEN,
    bootstrapMaintainerIds: [],
    calendarInviteRunner: async () => {},
    accountApprovedEmailRunner: async () => {},
    executor: {
      execute: async (proposal) => {
        executed.push(proposal);
        return { handled: true };
      },
    },
    memberSheet: {
      spreadsheetId: "sheet-1",
      tab: "PeopleList",
      ...(options.gid === null
        ? {}
        : { resolveTab: async () => ({ tab: "PeopleList", gid: options.gid ?? 1516467851 }) }),
      read: vi.fn(async () => [HEADER, ...(options.sheetRows ?? [])]),
    },
  });
  await new Promise<void>((resolve, reject) => {
    mock.server.once("error", reject);
    mock.server.listen(0, "127.0.0.1", () => {
      mock.server.off("error", reject);
      resolve();
    });
  });
  running.push(mock);
  const address = mock.server.address();
  if (!address || typeof address === "string") {
    throw new Error("missing mock service address");
  }
  const baseUrl = `http://127.0.0.1:${address.port}`;
  const seed = (input: AdminBotLabMemberInput) => {
    const result = mock.service.upsertLabMember(withCompleteProfile(input));
    if (!result.ok) {
      throw new Error(result.error.message);
    }
  };
  const login = async (memberId: string, email: string) => {
    await fetch(`${baseUrl}/auth/claim`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ member_id: memberId, email, password: "correcthorse" }),
    });
    const pending = (await (
      await fetch(`${baseUrl}/auth/registrations?status=pending`, {
        headers: { Authorization: `Bearer ${SERVICE_TOKEN}` },
      })
    ).json()) as { registrations: Array<{ id: string; member_id?: string }> };
    const registration = pending.registrations.find((entry) => entry.member_id === memberId);
    if (!registration) {
      throw new Error(`no pending registration for ${memberId}`);
    }
    const approved = await mock.auth.approveRegistration(registration.id, "seed-admin");
    if (!approved.ok) {
      throw new Error(approved.error.message);
    }
    const res = await fetch(`${baseUrl}/auth/login`, {
      method: "POST",
      headers: jsonHeaders(),
      body: JSON.stringify({ email, password: "correcthorse" }),
    });
    return ((await res.json()) as { session_token: string }).session_token;
  };
  seed({ id: "root", name: "Root", email: "root@example.test", privilege_level: "maintainer" });
  seed({ id: "pat", name: "Pat", email: "pat@example.test", privilege_level: "member" });
  seed({ id: "quinn", name: "Quinn", email: "quinn@example.test", privilege_level: "member" });
  const root = await login("root", "root@example.test");
  // Pat can sign in, so deleting Pat needs force.
  await login("pat", "pat@example.test");
  const remove = (memberId: string, query = "", body?: unknown) =>
    fetch(`${baseUrl}/lab/members/${memberId}${query}`, {
      method: "DELETE",
      headers: jsonHeaders({ Authorization: `Bearer ${root}` }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const exists = (memberId: string) =>
    (
      mock.service as never as { store: { getLabMember: (id: string) => unknown } }
    ).store.getLabMember(memberId) !== undefined;
  return { mock, executed, remove, exists };
}

describe("DELETE /lab/members/:id", () => {
  it("refuses a member who can still sign in, then deletes with ?force=true and no body", async () => {
    const { exists, remove } = await lab();

    const refused = await remove("pat");
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: { message: string } }).error.message).toMatch(
      /sign-in credential/u,
    );
    expect(exists("pat")).toBe(true);

    const forced = await remove("pat", "?force=true");
    expect(forced.status).toBe(200);
    expect(((await forced.json()) as { deleted_id: string }).deleted_id).toBe("pat");
    expect(exists("pat")).toBe(false);
  });

  it("still accepts force in the body", async () => {
    const { exists, remove } = await lab();
    expect((await remove("pat", "", { force: true })).status).toBe(200);
    expect(exists("pat")).toBe(false);
  });

  it("removes every roster row of the deleted member in one approved sheet.delete_rows", async () => {
    const { executed, remove } = await lab({
      sheetRows: [
        ["Pat", "full", "pat@example.test", "pat"],
        ["Quinn", "full", "quinn@example.test", "quinn"],
        // A duplicate row without an id, matched by address.
        ["Pat P.", "full", "pat@example.test", ""],
      ],
    });

    const res = await remove("pat", "?force=true");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { sheet: { status: string; sheet_rows?: number[] } };
    expect(body.sheet).toMatchObject({ status: "done", sheet_rows: [2, 4] });
    const deletion = executed.find((proposal) => proposal.type === "sheet.delete_rows");
    expect(deletion?.proposed_payload).toMatchObject({
      spreadsheet_id: "sheet-1",
      sheet_id: 1516467851,
      member_id: "pat",
      rows: [2, 4],
    });
  });

  it("reports the sheet as skipped when the member has no row", async () => {
    const { executed, remove } = await lab({
      sheetRows: [["Quinn", "full", "quinn@example.test", "quinn"]],
    });
    const res = await remove("quinn");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { sheet: { status: string } }).sheet.status).toBe("done");
    expect(executed.some((proposal) => proposal.type === "sheet.delete_rows")).toBe(true);

    const none = await remove("pat", "?force=true");
    expect(((await none.json()) as { sheet: { status: string } }).sheet.status).toBe("skipped");
  });

  it("skips the sheet when the tab has no gid to delete rows by", async () => {
    const { executed, remove } = await lab({
      gid: null,
      sheetRows: [["Quinn", "full", "quinn@example.test", "quinn"]],
    });
    const res = await remove("quinn");
    expect(res.status).toBe(200);
    expect(((await res.json()) as { sheet: { status: string } }).sheet.status).toBe("skipped");
    expect(executed.some((proposal) => proposal.type === "sheet.delete_rows")).toBe(false);
  });
});
