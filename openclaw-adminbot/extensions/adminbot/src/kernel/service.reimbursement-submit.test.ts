// Queuing a cleared package for the funder's office: who it goes to, who answers it, that an admin
// approves it before anything is sent, and the ways it refuses.
import { describe, expect, it } from "vitest";
import { createGogAdminBotExecutor } from "../connectors/gog.js";
import type { AdminBotStoredProposal } from "../contracts/actions.js";
import { AdminBotService } from "./service.js";

function unwrap<T>(
  result: { ok: true; payload: T } | { ok: false; error: { message: string } },
): T {
  if (!result.ok) {
    throw new Error(result.error.message);
  }
  return result.payload;
}

const ARTIFACTS = [{ filename: "MPI_IS_Reimbursement_Ada.pdf", data_base64: "JVBERi0=" }];
const ADA = { claimantName: "Ada Lovelace", claimantEmail: "ada@cs.toronto.edu" };
const EXTERNAL = { ...ADA, claimantRoute: "external" as const };

type Submitted = { status: string; proposal_id: string; to: string; reply_to: string };

function seeded(settings: Record<string, string> = {}) {
  const executed: AdminBotStoredProposal[] = [];
  const service = new AdminBotService(undefined, {
    executor: {
      execute: async (proposal) => {
        executed.push(proposal);
        return { handled: proposal.type === "reimbursement.submit" };
      },
    },
  });
  unwrap(
    service.upsertLabMember({
      id: "ada",
      name: "Ada Lovelace",
      email: "ada@cs.toronto.edu",
      correspondence_email: "ada.personal@example.org",
      privilege_level: "member",
      status: "active",
    } as never),
  );
  if (Object.keys(settings).length) {
    unwrap(service.updateSettings(settings as never, "admin"));
  }
  return { service, executed };
}

/** Approve as an admin and run it, the path every reimbursement mail now takes. */
async function approveAndRun(service: AdminBotService, proposalId: string) {
  const proposal = service.getProposal(proposalId)!;
  unwrap(
    service.approve(proposalId, {
      payload_hash: proposal.payload_hash,
      approver_id: "admin",
      approver_role: "admin",
    }),
  );
  unwrap(await service.execute(proposalId, { dry_run: false }));
}

describe("submitReimbursement", () => {
  it("queues the mail for an admin and sends it only once approved", async () => {
    const { service, executed } = seeded({ reimbursement_mpi_email: "secretariat@tue.mpg.de" });
    const result = unwrap(
      await service.submitReimbursement({
        funder: "MPI-IS",
        memberId: "ada",
        artifacts: ARTIFACTS,
        tripTitle: "EMNLP 2026",
        ...ADA,
      }),
    ) as Submitted;
    expect(result.to).toBe("secretariat@tue.mpg.de");
    expect(result.status).toBe("pending_approval");
    // Nothing leaves before an admin approves it.
    expect(executed).toHaveLength(0);
    await approveAndRun(service, result.proposal_id);
    expect(executed).toHaveLength(1);
    const payload = executed[0]?.proposed_payload as Record<string, unknown>;
    expect(payload.to).toBe("secretariat@tue.mpg.de");
    expect(payload.attachments).toHaveLength(1);
    expect(String(payload.subject)).toContain("Ada Lovelace");
  });

  it("sets reply-to to the correspondence address, not the bot", async () => {
    const { service, executed } = seeded({ reimbursement_dcs_email: "gizelda@cs.toronto.edu" });
    const result = unwrap(
      await service.submitReimbursement({
        funder: "DCS",
        memberId: "ada",
        artifacts: ARTIFACTS,
        ...EXTERNAL,
      }),
    ) as Submitted;
    await approveAndRun(service, result.proposal_id);
    // A reply landing in a bot mailbox is a question nobody answers.
    expect(result.reply_to).toBe("ada.personal@example.org");
    const payload = executed[0]!.proposed_payload as Record<string, unknown>;
    expect(payload.reply_to).toBe("ada.personal@example.org");
    const calls: string[][] = [];
    const connector = createGogAdminBotExecutor({ run: async (args) => void calls.push(args) });
    await connector.execute(executed[0]!);
    const args = calls[0]!;
    expect(args).toContain("--cc");
    expect(args).toContain("--reply-to");
    expect(args[args.indexOf("--cc") + 1]).toBe("ada.personal@example.org");
    expect(args[args.indexOf("--reply-to") + 1]).toBe("ada.personal@example.org");
  });

  it("copies the account address when no correspondence address is set", async () => {
    const { service, executed } = seeded({ reimbursement_dcs_email: "finance@example.org" });
    unwrap(service.upsertLabMember({ id: "ada", correspondence_email: "" } as never));
    const result = unwrap(
      await service.submitReimbursement({
        funder: "DCS",
        memberId: "ada",
        artifacts: ARTIFACTS,
        ...EXTERNAL,
      }),
    ) as Submitted;
    await approveAndRun(service, result.proposal_id);
    const payload = executed[0]?.proposed_payload as Record<string, unknown>;
    expect(payload.cc).toEqual(["ada@cs.toronto.edu"]);
    expect(payload.reply_to).toBe("ada@cs.toronto.edu");
  });

  it("routes by funder, so one office never receives the other's package", async () => {
    const { service } = seeded({
      reimbursement_dcs_email: "gizelda@cs.toronto.edu",
      reimbursement_mpi_email: "secretariat@tue.mpg.de",
    });
    const dcs = unwrap(
      await service.submitReimbursement({
        funder: "DCS",
        memberId: "ada",
        artifacts: ARTIFACTS,
        ...EXTERNAL,
      }),
    ) as Submitted;
    const mpi = unwrap(
      await service.submitReimbursement({
        funder: "MPI-IS",
        memberId: "ada",
        artifacts: ARTIFACTS,
        ...ADA,
      }),
    ) as Submitted;
    expect(dcs.to).toBe("gizelda@cs.toronto.edu");
    expect(mpi.to).toBe("secretariat@tue.mpg.de");
  });

  it("refuses rather than guessing when the office address is unset", async () => {
    const { service, executed } = seeded();
    const result = await service.submitReimbursement({
      funder: "MPI-IS",
      memberId: "ada",
      artifacts: ARTIFACTS,
      ...ADA,
    });
    expect(result).toMatchObject({ ok: false, status: 400 });
    expect(String((result as { error: { message: string } }).error.message)).toContain(
      "reimbursement_mpi_email",
    );
    // Nothing was sent: an unset recipient is not a reason to fall back to somebody plausible.
    expect(executed).toEqual([]);
  });

  it("refuses with nothing to attach", async () => {
    const { service } = seeded({ reimbursement_dcs_email: "gizelda@cs.toronto.edu" });
    expect(
      await service.submitReimbursement({
        funder: "DCS",
        memberId: "ada",
        artifacts: [],
        ...EXTERNAL,
      }),
    ).toMatchObject({ ok: false, status: 400 });
  });

  it("goes through the proposal machinery, so the send is audited", async () => {
    const { service } = seeded({ reimbursement_dcs_email: "gizelda@cs.toronto.edu" });
    const result = unwrap(
      await service.submitReimbursement({
        funder: "DCS",
        memberId: "ada",
        artifacts: ARTIFACTS,
        ...EXTERNAL,
      }),
    ) as Submitted;
    expect(result.proposal_id).toMatch(/^act_/u);
    const audit = service
      .listAuditEvents()
      .filter((event) => event.action_id === result.proposal_id);
    expect(audit.length).toBeGreaterThan(0);
  });

  it("refuses a package that names somebody else", async () => {
    const { service, executed } = seeded({ reimbursement_dcs_email: "gizelda@cs.toronto.edu" });
    const result = await service.submitReimbursement({
      funder: "DCS",
      memberId: "ada",
      artifacts: ARTIFACTS,
      claimantName: "Charles Babbage",
      claimantEmail: "charles@example.org",
      claimantRoute: "external",
    });
    expect(result).toMatchObject({ ok: false, status: 403 });
    expect(unwrap(service.listPending()).proposals).toEqual([]);
    expect(executed).toEqual([]);
  });

  it("accepts the member's correspondence address or their own name", async () => {
    const { service } = seeded({ reimbursement_dcs_email: "gizelda@cs.toronto.edu" });
    for (const claimant of [
      { claimantName: "", claimantEmail: "ADA.personal@example.org" },
      { claimantName: "ada  lovelace", claimantEmail: "ada.other@example.net" },
    ]) {
      const result = await service.submitReimbursement({
        funder: "DCS",
        memberId: "ada",
        artifacts: ARTIFACTS,
        tripTitle: claimant.claimantEmail,
        claimantRoute: "external",
        ...claimant,
      });
      expect(result.ok).toBe(true);
    }
  });

  it("sends a DCS internal claimant to Concur and mails nothing", async () => {
    const { service, executed } = seeded({ reimbursement_dcs_email: "gizelda@cs.toronto.edu" });
    const result = unwrap(
      await service.submitReimbursement({
        funder: "DCS",
        memberId: "ada",
        artifacts: ARTIFACTS,
        ...ADA,
        claimantRoute: "internal",
      }),
    );
    expect(result.status).toBe("use_concur");
    expect(JSON.stringify(result)).toContain("Concur");
    expect(unwrap(service.listPending()).proposals).toEqual([]);
    expect(executed).toEqual([]);
  });

  it("asks a DCS claimant for their route rather than guessing it from the email domain", async () => {
    const { service } = seeded({ reimbursement_dcs_email: "gizelda@cs.toronto.edu" });
    expect(
      await service.submitReimbursement({
        funder: "DCS",
        memberId: "ada",
        artifacts: ARTIFACTS,
        ...ADA,
      }),
    ).toMatchObject({ ok: false, status: 400 });
  });

  it("will not run without an admin's approval", async () => {
    const { service, executed } = seeded({ reimbursement_dcs_email: "gizelda@cs.toronto.edu" });
    const result = unwrap(
      await service.submitReimbursement({
        funder: "DCS",
        memberId: "ada",
        artifacts: ARTIFACTS,
        ...EXTERNAL,
      }),
    ) as Submitted;
    expect((await service.execute(result.proposal_id, { dry_run: false })).ok).toBe(false);
    expect(executed).toEqual([]);
  });
});
