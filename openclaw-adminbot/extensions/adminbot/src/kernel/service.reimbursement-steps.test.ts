// The admin queue for step-by-step claims: a finished claim is submitted, an admin approves or
// returns it, and an edit afterwards takes it back out. Nothing here reaches the finance office.
import { describe, expect, it } from "vitest";
import type { ReimbursementClaim } from "../contracts/reimbursement-steps.js";
import { createReimbursementStepsStore } from "../persistence/reimbursement-steps.js";
import { newReimbursementClaim } from "../workflows/reimbursements/steps.js";
import {
  ReimbursementStepsService,
  type ReimbursementStepsViewer,
} from "./service.reimbursement-steps.js";

const NOW = new Date("2026-12-01T12:00:00Z");
const MEMBER: ReimbursementStepsViewer = {
  memberId: "m-ada",
  memberName: "Ada Synthetic",
  admin: false,
  impersonated: false,
};
const OTHER: ReimbursementStepsViewer = { ...MEMBER, memberId: "m-bo", memberName: "Bo Synthetic" };
const ADMIN: ReimbursementStepsViewer = {
  memberId: "m-admin",
  memberName: "Lab Admin",
  admin: true,
  impersonated: false,
};

function setup(change: Partial<ReimbursementClaim> = {}) {
  const store = createReimbursementStepsStore();
  const service = new ReimbursementStepsService({
    store: { reimbursementStepsStore: () => store },
    now: () => NOW,
  });
  const claim: ReimbursementClaim = {
    ...newReimbursementClaim({ id: "rc_1", memberId: MEMBER.memberId, now: NOW }),
    funder: "DCS",
    claimant_route: "external",
    fields: { currency: "USD", dcs_region: "ca-us" },
    current_step: "review",
    finished_at: NOW.toISOString(),
    ...change,
  };
  store.saveClaim(claim);
  return { service, store };
}

function payload<T>(result: { ok: boolean; status: number; payload?: T }): T {
  expect(result.ok).toBe(true);
  return result.payload as T;
}

describe("reimbursement claim queue", () => {
  it("queues a finished claim for admins and lets an admin approve it", () => {
    const { service } = setup();
    const submitted = payload(service.submitClaim("rc_1", MEMBER));
    expect(submitted.claim.submission).toMatchObject({ status: "pending" });

    expect(payload(service.overview(MEMBER)).queue).toBeUndefined();
    expect(payload(service.overview(MEMBER)).claims[0]!.submission).toBe("pending");
    const queue = payload(service.overview(ADMIN)).queue!;
    expect(queue.map((entry) => entry.id)).toEqual(["rc_1"]);

    // The admin can open the queued claim; another member still cannot.
    expect(service.claim("rc_1", ADMIN).ok).toBe(true);
    expect(service.claim("rc_1", OTHER).status).toBe(404);

    const approved = payload(service.decideClaim("rc_1", { decision: "approve" }, ADMIN));
    expect(approved.claim.submission).toMatchObject({
      status: "approved",
      decided_by: "Lab Admin",
    });
    expect(payload(service.overview(ADMIN)).queue).toEqual([]);
  });

  it("needs a reason to return a claim, and only an admin may decide", () => {
    const { service } = setup();
    service.submitClaim("rc_1", MEMBER);
    expect(service.decideClaim("rc_1", { decision: "approve" }, MEMBER).status).toBe(403);
    expect(service.decideClaim("rc_1", { decision: "return" }, ADMIN).status).toBe(400);
    expect(service.decideClaim("rc_1", { decision: "maybe" }, ADMIN).status).toBe(400);
    const returned = payload(
      service.decideClaim("rc_1", { decision: "return", note: "Hotel folio is missing." }, ADMIN),
    );
    expect(returned.claim.submission).toMatchObject({
      status: "returned",
      note: "Hotel folio is missing.",
    });
    // Nothing left to decide.
    expect(service.decideClaim("rc_1", { decision: "approve" }, ADMIN).status).toBe(404);
  });

  it("refuses unfinished claims and DCS internal claimants, who file in Concur", () => {
    expect(setup({ finished_at: undefined }).service.submitClaim("rc_1", MEMBER).status).toBe(409);
    expect(
      setup({ claimant_route: "internal", fields: { currency: "CAD" } }).service.submitClaim(
        "rc_1",
        MEMBER,
      ).status,
    ).toBe(409);
    expect(
      setup({ fields: { currency: "CAD", dcs_region: "ca-us" } }).service.submitClaim(
        "rc_1",
        MEMBER,
      ).status,
    ).toBe(409);
    expect(setup().service.submitClaim("rc_1", OTHER).status).toBe(404);
  });

  it("queues internal USD for admin review and reserves CAD for delegate review", () => {
    const usd = setup({ claimant_route: "internal", fields: { currency: "USD" } });
    expect(payload(usd.service.submitClaim("rc_1", MEMBER)).claim.submission?.status).toBe(
      "pending",
    );
    const cad = setup({
      claimant_route: "internal",
      fields: { currency: "CAD", concur_report_reference: "SAMPLE", purpose: "Conference" },
    });
    expect(cad.service.submitClaim("rc_1", MEMBER).status).toBe(409);
    const draft = payload(cad.service.updateClaim("rc_1", {}, MEMBER)).draft;
    expect(draft.body).toContain("before I submit");
    expect(draft.body).toContain("SAMPLE");
    expect(draft.attachments).toEqual([]);
  });

  it("takes a claim back out of the queue when the member edits a step", () => {
    const { service } = setup({ confirmed: ["funder", "trip"] });
    service.submitClaim("rc_1", MEMBER);
    const edited = payload(
      service.updateClaim("rc_1", { fields: { trip_title: "Changed" } }, MEMBER),
    );
    expect(edited.claim.submission).toBeUndefined();
    expect(payload(service.overview(ADMIN)).queue).toEqual([]);
  });
});
