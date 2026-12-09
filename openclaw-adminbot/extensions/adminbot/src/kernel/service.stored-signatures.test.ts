// The catch-up for signature requests already on file, and the denied paths of the sweep.
import { describe, expect, it } from "vitest";
import { AdminBotService } from "./service.js";

function unwrap<T>(
  result: { ok: true; payload: T } | { ok: false; error: { message: string } },
): T {
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.payload;
}

const NOW = "2026-12-09T09:00:00Z";

function lab(options: { head?: "ok" | "none" | "no-email" } = {}) {
  const sent: { to: string; subject: string; body: string }[] = [];
  const service = new AdminBotService(undefined, {
    executor: {
      execute: async (proposal) => {
        if (proposal.type !== "logistics.urgent_signature_notice") {
          return { handled: false };
        }
        sent.push(proposal.proposed_payload as never);
        return { handled: true };
      },
    },
  });
  unwrap(service.upsertLabMember({ id: "ada", name: "Ada Lovelace", privilege_level: "member" }));
  unwrap(service.upsertLabMember({ id: "grace", name: "Grace Hopper", privilege_level: "member" }));
  const head = options.head ?? "ok";
  if (head !== "none") {
    unwrap(
      service.upsertLabMember({
        id: "zhijing",
        name: "Zhijing Jin",
        privilege_level: "admin",
        ...(head === "ok" ? { email: "zjin@cs.toronto.edu" } : {}),
      }),
    );
    unwrap(service.updateSettings({ head_professor_member_id: "zhijing" } as never));
  }
  return { service, sent };
}

function file(service: AdminBotService, memberId: string, date: string, url: string) {
  return unwrap(
    service.submitLogisticsRequest(memberId, {
      kind: "document_signature",
      document_url: url,
      signature_deadline: date,
    }),
  );
}

describe("sweepStoredSignatureRequests", () => {
  it("previews by default and sends, stamps and audits nothing", async () => {
    const { service, sent } = lab();
    file(service, "ada", "2026-12-11", "https://drive.google.com/a");
    const first = unwrap(await service.sweepStoredSignatureRequests("cli", { nowIso: NOW }));
    expect(first.dry_run).toBe(true);
    expect(first.recipient).toBe("zjin@cs.toronto.edu");
    expect(first.notified).toHaveLength(1);
    // Previewing twice shows the same thing: nothing was said, so nothing is silenced.
    const second = unwrap(await service.sweepStoredSignatureRequests("cli", { nowIso: NOW }));
    expect(second.notified).toHaveLength(1);
    expect(sent).toHaveLength(0);
    expect(service.listAuditEvents().some((event) => event.type === "urgent_signature.swept")).toBe(
      false,
    );
  });

  it("sends one mail for every due request, once, and audits it", async () => {
    const { service, sent } = lab();
    file(service, "ada", "2026-12-11", "https://drive.google.com/a");
    file(service, "grace", "2026-12-10", "https://drive.google.com/b");
    file(service, "grace", "2026-12-30", "https://drive.google.com/far");
    const first = unwrap(
      await service.sweepStoredSignatureRequests("cli", { nowIso: NOW, dryRun: false }),
    );
    expect(first.dry_run).toBe(false);
    expect(first.notified.map((entry) => entry.member_name)).toEqual([
      "Grace Hopper",
      "Ada Lovelace",
    ]);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.subject).toBe("2 signature requests are waiting");
    expect(sent[0]?.body).toContain("https://drive.google.com/a");
    const audit = service
      .listAuditEvents()
      .filter((event) => event.type === "urgent_signature.swept");
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actor).toBe("cli");
    const second = unwrap(
      await service.sweepStoredSignatureRequests("cli", { nowIso: NOW, dryRun: false }),
    );
    expect(second.notified).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("skips settled requests", async () => {
    const { service, sent } = lab();
    const request = file(service, "ada", "2026-12-11", "https://drive.google.com/a");
    unwrap(service.withdrawLogisticsRequest(request.id, "ada"));
    const result = unwrap(
      await service.sweepStoredSignatureRequests("cli", { nowIso: NOW, dryRun: false }),
    );
    expect(result.notified).toEqual([]);
    expect(sent).toHaveLength(0);
  });

  it("answers 409 when something is due and there is no head professor or no address", async () => {
    for (const head of ["none", "no-email"] as const) {
      const { service, sent } = lab({ head });
      file(service, "ada", "2026-12-11", "https://drive.google.com/a");
      for (const dryRun of [true, false]) {
        const result = await service.sweepStoredSignatureRequests("cli", { nowIso: NOW, dryRun });
        expect(result.ok).toBe(false);
        expect(!result.ok && result.status).toBe(409);
      }
      expect(sent).toHaveLength(0);
    }
  });

  it("is quiet, not an error, when nothing is due and no head professor is set", async () => {
    const { service } = lab({ head: "none" });
    file(service, "ada", "2026-12-30", "https://drive.google.com/far");
    expect(unwrap(await service.sweepStoredSignatureRequests("cli", { nowIso: NOW }))).toEqual({
      dry_run: true,
      notified: [],
    });
  });
});
