// An urgent signature request reaches the head professor once, either as it is filed or from the
// on-demand sweep. The executor is a stub: nothing here sends mail.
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

function lab(
  options: { headProfessor?: "none" | "no-email" | "ok"; failSend?: () => boolean } = {},
) {
  const sent: { to: string; subject: string; body: string }[] = [];
  const service = new AdminBotService(undefined, {
    executor: {
      execute: async (proposal) => {
        if (proposal.type !== "logistics.urgent_signature_notice") {
          return { handled: false };
        }
        if (options.failSend?.()) {
          throw new Error("mail is down");
        }
        sent.push(proposal.proposed_payload as never);
        return { handled: true };
      },
    },
  });
  unwrap(service.upsertLabMember({ id: "ada", name: "Ada Lovelace", privilege_level: "member" }));
  unwrap(service.upsertLabMember({ id: "grace", name: "Grace Hopper", privilege_level: "member" }));
  const head = options.headProfessor ?? "ok";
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

/** Files a signature request for `memberId` due on `date` (end of that day, AoE). */
function file(
  service: AdminBotService,
  date: string,
  memberId = "ada",
  url = "https://drive.google.com/x",
) {
  return unwrap(
    service.submitLogisticsRequest(memberId, {
      kind: "document_signature",
      document_url: url,
      signature_deadline: date,
      description: "visa form",
    }),
  );
}

describe("notifyUrgentSignatureRequest", () => {
  it("mails the head professor once for a request due inside the window", async () => {
    const { service, sent } = lab();
    const request = file(service, "2026-12-11");
    const result = unwrap(
      await service.notifyUrgentSignatureRequest("ada", request.id, { nowIso: NOW }),
    );
    expect(result).toEqual({ notified: true, recipient: "zjin@cs.toronto.edu" });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe("zjin@cs.toronto.edu");
    expect(sent[0]?.subject).toContain("Ada Lovelace");
    expect(sent[0]?.body).toContain("https://drive.google.com/x");
    expect(sent[0]?.body).toContain("visa form");
    const audit = service
      .listAuditEvents()
      .filter((event) => event.type === "urgent_signature.notified");
    expect(audit).toHaveLength(1);
    expect(audit[0]?.actor).toBe("ada");
    expect(audit[0]?.details).toMatchObject({ to: "zjin@cs.toronto.edu", request_id: request.id });
  });

  it("never says the same request and deadline twice", async () => {
    const { service, sent } = lab();
    const request = file(service, "2026-12-11");
    unwrap(await service.notifyUrgentSignatureRequest("ada", request.id, { nowIso: NOW }));
    const again = unwrap(
      await service.notifyUrgentSignatureRequest("ada", request.id, { nowIso: NOW }),
    );
    expect(again).toEqual({ notified: false });
    // The sweep reads the same ledger, so it does not repeat the filing-time notice either.
    const swept = unwrap(
      await service.sweepStoredSignatureRequests("cli", { nowIso: NOW, dryRun: false }),
    );
    expect(swept.notified).toEqual([]);
    expect(sent).toHaveLength(1);
  });

  it("stays quiet for a deadline outside the window, in the past, or on a settled request", async () => {
    const { service, sent } = lab();
    const far = file(service, "2026-12-20", "ada", "https://drive.google.com/far");
    const past = file(service, "2026-12-01", "ada", "https://drive.google.com/past");
    for (const request of [far, past]) {
      expect(
        unwrap(await service.notifyUrgentSignatureRequest("ada", request.id, { nowIso: NOW })),
      ).toEqual({ notified: false });
    }
    const withdrawn = file(service, "2026-12-11", "ada", "https://drive.google.com/withdrawn");
    unwrap(service.withdrawLogisticsRequest(withdrawn.id, "ada"));
    expect(
      unwrap(await service.notifyUrgentSignatureRequest("ada", withdrawn.id, { nowIso: NOW })),
    ).toEqual({ notified: false });
    expect(sent).toHaveLength(0);
  });

  it("honours a custom window", async () => {
    const { service, sent } = lab();
    const request = file(service, "2026-12-14");
    expect(
      unwrap(await service.notifyUrgentSignatureRequest("ada", request.id, { nowIso: NOW })),
    ).toEqual({ notified: false });
    unwrap(
      await service.notifyUrgentSignatureRequest("ada", request.id, { nowIso: NOW, leadDays: 6 }),
    );
    expect(sent).toHaveLength(1);
  });

  it("is only for the requester's own signature request", async () => {
    const { service, sent } = lab();
    const request = file(service, "2026-12-11");
    const other = await service.notifyUrgentSignatureRequest("grace", request.id, { nowIso: NOW });
    expect(other.ok).toBe(false);
    expect(!other.ok && other.status).toBe(404);
    const missing = await service.notifyUrgentSignatureRequest("ada", "logreq_nope", {
      nowIso: NOW,
    });
    expect(!missing.ok && missing.status).toBe(404);
    const letters = unwrap(
      service.submitLogisticsRequest("ada", {
        kind: "recommendation_letters",
        schools: [{ school: "MIT", letter_deadline: "2026-12-11" }],
        facts: [{ project: "AdminBot", contribution: "wrote the approval gate" }],
      }),
    );
    expect(
      unwrap(await service.notifyUrgentSignatureRequest("ada", letters.id, { nowIso: NOW })),
    ).toEqual({ notified: false });
    expect(sent).toHaveLength(0);
  });

  it("answers 409 with no head professor or no address, and sends nothing", async () => {
    for (const headProfessor of ["none", "no-email"] as const) {
      const { service, sent } = lab({ headProfessor });
      const request = file(service, "2026-12-11");
      const result = await service.notifyUrgentSignatureRequest("ada", request.id, { nowIso: NOW });
      expect(result.ok).toBe(false);
      expect(!result.ok && result.status).toBe(409);
      expect(sent).toHaveLength(0);
      expect(
        service.listAuditEvents().some((event) => event.type === "urgent_signature.notified"),
      ).toBe(false);
    }
  });

  it("reports a failed send, leaves the request filed, and tries again next time", async () => {
    let failing = true;
    const { service, sent } = lab({ failSend: () => failing });
    const request = file(service, "2026-12-11");
    const failed = await service.notifyUrgentSignatureRequest("ada", request.id, { nowIso: NOW });
    expect(!failed.ok && failed.status).toBe(502);
    expect(service.listLogisticsRequests("ada").ok).toBe(true);
    expect(
      service.listAuditEvents().some((event) => event.type === "urgent_signature.notified"),
    ).toBe(false);
    failing = false;
    unwrap(await service.notifyUrgentSignatureRequest("ada", request.id, { nowIso: NOW }));
    expect(sent).toHaveLength(1);
  });
});
