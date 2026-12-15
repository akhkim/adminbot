// Deleting a member who can still sign in: the service refuses, the page asks the admin a second,
// explicit question, and only their yes sends `force`. Fetch is stubbed; the page reload is mocked.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStorageMock } from "../../../test-helpers/storage.ts";
import type { UiSettings } from "../../storage.ts";
import { saveStoredMemberSession } from "../auth/session.ts";
import type { AdminBotHost } from "./admin.ts";
import { deleteAdminBotMember } from "./members.ts";

vi.mock("./admin.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./admin.ts")>()),
  loadAdminBot: vi.fn(async () => {}),
}));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const CREDENTIAL_REFUSAL = json(
  { error: { message: "pat still has a sign-in credential; pass force to delete anyway." } },
  409,
);
const DELETED = json({
  deleted_id: "pat",
  deleted_name: "Pat",
  removed: {},
  sheet: { status: "done", sheet_rows: [12] },
});

function createHost() {
  return {
    settings: { adminBotUrl: "https://admin.safe.eu" } as UiSettings,
    adminBotNotice: null,
    requestUpdate: vi.fn(),
  } as unknown as AdminBotHost;
}

describe("deleteAdminBotMember", () => {
  beforeEach(() => {
    vi.stubGlobal("localStorage", createStorageMock());
    saveStoredMemberSession({ sessionToken: "tok", memberId: "root" } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("asks again on a sign-in refusal and sends force only after a yes", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(CREDENTIAL_REFUSAL)
      .mockResolvedValueOnce(DELETED);
    const confirmForce = vi.fn((_text: string) => true);
    const host = createHost();

    await deleteAdminBotMember(host, "pat", { confirmForce });

    expect(confirmForce).toHaveBeenCalledOnce();
    expect(confirmForce.mock.calls[0]?.[0]).toMatch(/sign-in account/u);
    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(String(fetchSpy.mock.calls[0]![0])).not.toContain("force");
    expect(String(fetchSpy.mock.calls[1]![0])).toContain("/lab/members/pat?force=true");
    expect(host.adminBotNotice).toEqual({
      kind: "success",
      text: "Deleted Pat. Their PeopleList row was removed.",
    });
  });

  it("keeps the account when the admin says no", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(CREDENTIAL_REFUSAL);
    const host = createHost();

    await deleteAdminBotMember(host, "pat", { confirmForce: () => false });

    expect(fetchSpy).toHaveBeenCalledOnce();
    expect(host.adminBotNotice?.kind).toBe("error");
  });

  it("shows a refusal that force cannot clear without asking", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      json({ error: { message: "Cannot delete the last maintainer." } }, 409),
    );
    const confirmForce = vi.fn(() => true);
    const host = createHost();

    await deleteAdminBotMember(host, "root", { confirmForce });

    expect(confirmForce).not.toHaveBeenCalled();
    expect(host.adminBotNotice).toEqual({
      kind: "error",
      text: "Cannot delete the last maintainer.",
    });
  });
});
