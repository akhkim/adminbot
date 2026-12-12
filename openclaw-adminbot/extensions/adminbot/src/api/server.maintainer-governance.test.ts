// The maintainer tier's refusals, end to end: what a plain admin may not do, what "view as" does
// not carry, and the floor of one maintainer that no route, approval or import may go below.
import { afterEach, describe, expect, it } from "vitest";
import type { AdminBotLabMember, AdminBotLabMemberInput } from "../contracts/actions.js";
import {
  LAST_MAINTAINER_REFUSAL,
  SELF_MAINTAINER_REMOVAL_REFUSAL,
} from "../contracts/maintainers.js";
import { withCompleteProfile } from "../contracts/profile-completion.test-helpers.js";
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

type Store = {
  getLabMember: (id: string) => AdminBotLabMember | undefined;
  saveLabMember: (member: AdminBotLabMember) => void;
};

const jsonHeaders = (extra: Record<string, string> = {}) => ({
  "Content-Type": "application/json",
  ...extra,
});

async function lab() {
  const mock = createAdminBotMockService({
    serviceToken: SERVICE_TOKEN,
    // Synthetic ids only: the rollout defaults must not match anybody seeded here.
    bootstrapMaintainerIds: [],
    calendarInviteRunner: async () => {},
    accountApprovedEmailRunner: async () => {},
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
  const store = (mock.service as never as { store: Store }).store;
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
  seed({ id: "deputy", name: "Deputy", email: "deputy@example.test", privilege_level: "admin" });
  seed({ id: "pat", name: "Pat", email: "pat@example.test", privilege_level: "member" });
  seed({ id: "quinn", name: "Quinn", email: "quinn@example.test", privilege_level: "member" });
  const root = await login("root", "root@example.test");
  const deputy = await login("deputy", "deputy@example.test");
  const call = (token: string, method: string, pathname: string, body?: unknown) =>
    fetch(`${baseUrl}${pathname}`, {
      method,
      headers: jsonHeaders({ Authorization: `Bearer ${token}` }),
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  return { baseUrl, mock, store, seed, login, root, deputy, call };
}

async function errorMessage(res: Response): Promise<string> {
  return ((await res.json()) as { error: { message: string } }).error.message;
}

describe("what a plain admin may not do", () => {
  it("refuses merge, purge and delete, and leaves the roster as it was", async () => {
    const { store, deputy, call } = await lab();

    const merge = await call(deputy, "POST", "/lab/members/merge", {
      survivor_id: "pat",
      duplicate_id: "quinn",
    });
    expect(merge.status).toBe(403);

    const purge = await call(deputy, "POST", "/lab/members/without-email/purge", {
      dry_run: false,
    });
    expect(purge.status).toBe(403);

    const remove = await call(deputy, "DELETE", "/lab/members/quinn", { force: true });
    expect(remove.status).toBe(403);

    expect(store.getLabMember("pat")).toBeDefined();
    expect(store.getLabMember("quinn")).toBeDefined();
  });

  it("refuses an admin who makes themselves a maintainer", async () => {
    const { store, deputy, call } = await lab();

    const res = await call(deputy, "PUT", "/lab/members/deputy", {
      name: "Deputy",
      privilege_level: "maintainer",
    });

    expect(res.status).toBe(403);
    expect(await errorMessage(res)).toContain("Only a maintainer");
    expect(store.getLabMember("deputy")?.privilege_level).toBe("admin");
  });

  it("still lets a maintainer make an admin a maintainer", async () => {
    const { store, root, call } = await lab();

    const res = await call(root, "PUT", "/lab/members/deputy", {
      name: "Deputy",
      privilege_level: "maintainer",
    });

    expect(res.status).toBe(200);
    expect(store.getLabMember("deputy")?.privilege_level).toBe("maintainer");
  });
});

describe("viewing as another maintainer", () => {
  it("carries none of the maintainer powers", async () => {
    const { store, seed, login, root, call } = await lab();
    seed({
      id: "keeper",
      name: "Keeper",
      email: "keeper@example.test",
      privilege_level: "maintainer",
    });
    await login("keeper", "keeper@example.test");
    const started = await call(root, "POST", "/auth/impersonate", { member_id: "keeper" });
    expect(started.status).toBe(200);
    const asKeeper = ((await started.json()) as { session_token: string }).session_token;

    const refused = [
      await call(asKeeper, "POST", "/lab/members/merge", {
        survivor_id: "pat",
        duplicate_id: "quinn",
      }),
      await call(asKeeper, "DELETE", "/lab/members/quinn", { force: true }),
      await call(asKeeper, "POST", "/lab/members/without-email/purge", { dry_run: false }),
      await call(asKeeper, "POST", "/lab/members/quinn/id", { new_id: "quinn-renamed" }),
      await call(asKeeper, "POST", "/lab/members/quinn/email", {
        new_email: "quinn.moved@example.test",
      }),
      await call(asKeeper, "PUT", "/lab/members/pat", { name: "Pat", privilege_level: "admin" }),
      await call(asKeeper, "PUT", "/lab/members/root", { name: "Root", privilege_level: "admin" }),
    ];
    expect(refused.map((res) => res.status)).toEqual([403, 403, 403, 403, 403, 403, 403]);

    const nested = await call(asKeeper, "POST", "/auth/impersonate", { member_id: "pat" });
    expect(nested.status).toBe(403);

    expect(store.getLabMember("quinn")?.email).toBe("quinn@example.test");
    expect(store.getLabMember("quinn-renamed")).toBeUndefined();
    expect(store.getLabMember("pat")?.privilege_level).toBe("member");
    expect(store.getLabMember("root")?.privilege_level).toBe("maintainer");
  });
});

describe("the lab keeps at least one maintainer", () => {
  it("refuses a maintainer removing their own maintainer access, even when others remain", async () => {
    const { store, seed, root, call } = await lab();
    seed({
      id: "keeper",
      name: "Keeper",
      email: "keeper@example.test",
      privilege_level: "maintainer",
    });

    const res = await call(root, "PUT", "/lab/members/root", {
      name: "Root",
      privilege_level: "admin",
    });

    expect(res.status).toBe(409);
    expect(await errorMessage(res)).toBe(SELF_MAINTAINER_REMOVAL_REFUSAL);
    expect(store.getLabMember("root")?.privilege_level).toBe("maintainer");
  });

  it("refuses demoting the last maintainer through any writer, and allows it while another remains", async () => {
    const { mock, store, seed, root, call } = await lab();

    // The importers and approvals reach the same funnel the editor does.
    const alone = mock.service.upsertLabMember({
      id: "root",
      name: "Root",
      privilege_level: "admin",
    });
    expect(alone.ok).toBe(false);
    expect(alone.ok ? undefined : alone.status).toBe(409);
    expect(alone.ok ? undefined : alone.error.message).toBe(LAST_MAINTAINER_REFUSAL);
    expect(store.getLabMember("root")?.privilege_level).toBe("maintainer");

    seed({
      id: "keeper",
      name: "Keeper",
      email: "keeper@example.test",
      privilege_level: "maintainer",
    });
    const demoteOther = await call(root, "PUT", "/lab/members/keeper", {
      name: "Keeper",
      privilege_level: "admin",
    });
    expect(demoteOther.status).toBe(200);
    expect(store.getLabMember("keeper")?.privilege_level).toBe("admin");

    // Root is the only maintainer again.
    const again = mock.service.upsertLabMember({
      id: "root",
      name: "Root",
      privilege_level: "member",
    });
    expect(again.ok ? undefined : again.status).toBe(409);
  });

  it("refuses merging the last maintainer's record into someone else's", async () => {
    const { store, root, call } = await lab();

    const res = await call(root, "POST", "/lab/members/merge", {
      survivor_id: "pat",
      duplicate_id: "root",
    });

    expect(res.status).toBe(409);
    expect(await errorMessage(res)).toBe(LAST_MAINTAINER_REFUSAL);
    expect(store.getLabMember("root")?.privilege_level).toBe("maintainer");
    expect(store.getLabMember("pat")?.privilege_level).toBe("member");
  });

  it("refuses deleting or purging the last maintainer, force or not", async () => {
    const { mock, store } = await lab();

    const deleted = mock.service.deleteLabMember({
      memberId: "root",
      actorId: "deputy",
      force: true,
    });
    expect(deleted.ok ? undefined : deleted.error.message).toBe(LAST_MAINTAINER_REFUSAL);
    expect(store.getLabMember("root")).toBeDefined();

    // A maintainer row with no address at all, the kind the purge sweeps up. Root is demoted
    // first so this one is the last maintainer.
    const at = new Date().toISOString();
    store.saveLabMember({
      id: "ghost",
      name: "Ghost",
      privilege_level: "maintainer",
      access: [],
      created_at: at,
      updated_at: at,
    });
    expect(
      mock.service.upsertLabMember({ id: "root", name: "Root", privilege_level: "admin" }).ok,
    ).toBe(true);
    const purge = mock.service.deleteMembersWithoutEmail({ actorId: "deputy", dryRun: false });
    expect(purge.ok).toBe(true);
    if (purge.ok) {
      expect(purge.payload.deleted.map((entry) => entry.id)).not.toContain("ghost");
      expect(purge.payload.blocked).toContainEqual({
        id: "ghost",
        name: "Ghost",
        reason: LAST_MAINTAINER_REFUSAL,
      });
    }
    expect(store.getLabMember("ghost")?.privilege_level).toBe("maintainer");
  });

  it("lets a maintainer delete another maintainer while one remains", async () => {
    const { store, seed, root, call } = await lab();
    seed({
      id: "keeper",
      name: "Keeper",
      email: "keeper@example.test",
      privilege_level: "maintainer",
    });

    const res = await call(root, "DELETE", "/lab/members/keeper", {});

    expect(res.status).toBe(200);
    expect(store.getLabMember("keeper")).toBeUndefined();
  });
});
