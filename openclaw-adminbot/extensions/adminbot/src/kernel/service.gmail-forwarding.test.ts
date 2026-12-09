import { describe, expect, it } from "vitest";
import { AdminBotService } from "./service.js";

describe("DCS Gmail forwarding preference", () => {
  it("accepts a member's explicit Gmail destination and lets them clear it", () => {
    const service = new AdminBotService();
    expect(
      service.upsertLabMember({ id: "ada", name: "Ada Example", privilege_level: "member" }).ok,
    ).toBe(true);
    expect(service.updateOwnProfile("ada", { gmail_forwarding_address: "ada@gmail.com" }).ok).toBe(
      true,
    );
    expect(service.listLabMembers()).toMatchObject({
      ok: true,
      payload: { members: [{ gmail_forwarding_address: "ada@gmail.com" }] },
    });
    expect(service.updateOwnProfile("ada", { gmail_forwarding_address: "" }).ok).toBe(true);
  });

  it("rejects non-Gmail and malformed destinations", () => {
    const service = new AdminBotService();
    expect(
      service.upsertLabMember({ id: "ada", name: "Ada Example", privilege_level: "member" }).ok,
    ).toBe(true);
    for (const address of ["ada@example.com", "not-an-address"]) {
      expect(service.updateOwnProfile("ada", { gmail_forwarding_address: address })).toMatchObject({
        ok: false,
        status: 400,
      });
    }
  });
});
