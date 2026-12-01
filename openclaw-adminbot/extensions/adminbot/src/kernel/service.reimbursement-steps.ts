// The step-by-step reimbursement prep: a member's claims, the admin's library, and the usage log.
//
// Nothing here leaves AdminBot. The email to finance is a link the member opens in their own Gmail;
// AdminBot never sends it and never writes to the finance office, so no action goes through the
// propose -> approve -> execute path. A finished claim is submitted to the lab admins first; only
// once an admin approves it does the page offer the draft to finance. DCS internal claimants file in
// Concur instead and are never queued here. What it writes is the member's own draft claim, and (admins
// only) the example library, the returned reasons and the finance address the link is addressed to.
//
// Claims belong to the member who started them. Another member asking for one gets 404, not 403:
// that someone else has a claim is theirs to know.
import { randomUUID } from "node:crypto";
import {
  isReimbursementStepId,
  type ReimbursementApprovedExample,
  type ReimbursementClaim,
  type ReimbursementClaimPatch,
  type ReimbursementClaimSummary,
  type ReimbursementClaimView,
  type ReimbursementConfirmResult,
  type ReimbursementQueueEntry,
  type ReimbursementLibrary,
  type ReimbursementReturnReason,
  type ReimbursementStepId,
  type ReimbursementStepsConfig,
  type ReimbursementStepsOverview,
  type ReimbursementUsageEventKind,
  type ReimbursementUsageReport,
} from "../contracts/reimbursement-steps.js";
import {
  createReimbursementStepsStore,
  type ReimbursementStepsStore,
} from "../persistence/reimbursement-steps.js";
import {
  validateApprovedExampleUpload,
  validateFinanceEmail,
  validateReturnReason,
} from "../workflows/reimbursements/approved-examples.js";
import { buildReimbursementEmailDraft } from "../workflows/reimbursements/gmail-draft.js";
import { collectJustifications } from "../workflows/reimbursements/justifications.js";
import {
  applyClaimPatch,
  confirmClaimStep,
  evaluateClaim,
  newReimbursementClaim,
} from "../workflows/reimbursements/steps.js";
import { buildReimbursementUsageReport } from "../workflows/reimbursements/usage.js";
import type { AdminBotServiceResponse } from "./service.js";

export type ReimbursementStepsViewer = {
  memberId: string;
  memberName: string;
  memberEmail?: string;
  admin: boolean;
  /**
   * An admin viewing as this member. They may look and edit as the member would, but nothing they
   * do counts as the member's use of the tool.
   */
  impersonated: boolean;
};

export type ReimbursementStepsHost = {
  store: { reimbursementStepsStore?(): ReimbursementStepsStore };
  now(): Date;
};

/** At most this many open drafts per member: enough for a few trips, not a dumping ground. */
export const MAX_OPEN_CLAIMS = 20;

// The memory store has no tables to reopen, so one instance per service store keeps its state.
const memoryStores = new WeakMap<object, ReimbursementStepsStore>();

type Result<T> = AdminBotServiceResponse<T>;
const ok = <T>(payload: T, status = 200): Result<T> => ({ ok: true, status, payload });
const fail = (status: number, message: string): Result<never> => ({
  ok: false,
  status,
  error: { message },
});
const NOT_FOUND = "No such reimbursement claim.";
const ADMIN_ONLY = "Only an admin can change the reimbursement library.";

function claimTitle(claim: ReimbursementClaim): string {
  return (
    [claim.fields.trip_title, claim.fields.trip_location].filter(Boolean).join(", ") ||
    "Untitled claim"
  );
}

function summary(claim: ReimbursementClaim): ReimbursementClaimSummary {
  return {
    id: claim.id,
    title: claimTitle(claim),
    current_step: claim.current_step,
    confirmed_steps: claim.confirmed.length,
    updated_at: claim.updated_at,
    ...(claim.finished_at ? { finished_at: claim.finished_at } : {}),
    ...(claim.submission ? { submission: claim.submission.status } : {}),
  };
}

function queueEntry(claim: ReimbursementClaim): ReimbursementQueueEntry {
  return {
    id: claim.id,
    title: claimTitle(claim),
    member_id: claim.member_id,
    claimant_name: claim.fields.claimant_name ?? "",
    ...(claim.funder ? { funder: claim.funder } : {}),
    ...(claim.claimant_route ? { claimant_route: claim.claimant_route } : {}),
    submitted_at: claim.submission?.submitted_at ?? claim.updated_at,
  };
}

/** DCS internal claimants file in Concur and email the report reference; they skip the queue. */
export function filesInConcur(claim: ReimbursementClaim): boolean {
  return claim.funder === "DCS" && claim.claimant_route === "internal";
}

const NOTE_LIMIT = 1_000;

export class ReimbursementStepsService {
  constructor(private readonly host: ReimbursementStepsHost) {}

  private get records(): ReimbursementStepsStore {
    const own = this.host.store.reimbursementStepsStore?.();
    if (own) {
      return own;
    }
    let store = memoryStores.get(this.host.store);
    if (!store) {
      store = createReimbursementStepsStore();
      memoryStores.set(this.host.store, store);
    }
    return store;
  }

  private record(
    viewer: ReimbursementStepsViewer,
    claimId: string,
    kind: ReimbursementUsageEventKind,
    step?: ReimbursementStepId,
  ): void {
    if (viewer.impersonated) {
      return;
    }
    this.records.recordEvent({
      member_id: viewer.memberId,
      member_name: viewer.memberName,
      claim_id: claimId,
      kind,
      ...(step ? { step } : {}),
      at: this.host.now().toISOString(),
    });
  }

  private ownClaim(id: string, viewer: ReimbursementStepsViewer): ReimbursementClaim | undefined {
    const claim = this.records.getClaim(id);
    return claim && claim.member_id === viewer.memberId ? claim : undefined;
  }

  /** The member's own claim, or, for an admin, any claim waiting in the queue. */
  private readableClaim(
    id: string,
    viewer: ReimbursementStepsViewer,
  ): ReimbursementClaim | undefined {
    const claim = this.records.getClaim(id);
    if (!claim) {
      return undefined;
    }
    if (claim.member_id === viewer.memberId) {
      return claim;
    }
    return viewer.admin && claim.submission?.status === "pending" ? claim : undefined;
  }

  private view(claim: ReimbursementClaim): ReimbursementClaimView {
    const records = this.records;
    const evaluations = evaluateClaim(claim, {
      now: this.host.now(),
      returnReasons: records.listReturnReasons(),
    });
    return {
      claim,
      evaluations,
      examples: records.listExamples(),
      draft: buildReimbursementEmailDraft({
        claim,
        evaluations,
        financeEmail: records.config().finance_email,
      }),
      justifications: collectJustifications(evaluations).map(({ step, check, rule_id, text }) =>
        rule_id ? { step, check, rule_id, text } : { step, check, text },
      ),
    };
  }

  overview(viewer: ReimbursementStepsViewer): Result<ReimbursementStepsOverview> {
    return ok({
      claims: this.records.listClaims(viewer.memberId).map(summary),
      ...(viewer.admin ? { queue: this.records.listPendingClaims().map(queueEntry) } : {}),
      finance_email_set: this.records.config().finance_email !== "",
      admin: viewer.admin,
    });
  }

  createClaim(viewer: ReimbursementStepsViewer): Result<ReimbursementClaimView> {
    const open = this.records.listClaims(viewer.memberId).filter((claim) => !claim.finished_at);
    if (open.length >= MAX_OPEN_CLAIMS) {
      return fail(409, `You have ${open.length} unfinished claims. Finish or delete one first.`);
    }
    // The member's own name and address are already on file; the rest of the trip is theirs to say.
    const claim = newReimbursementClaim({
      id: `rc_${randomUUID()}`,
      memberId: viewer.memberId,
      now: this.host.now(),
      fields: {
        claimant_name: viewer.memberName,
        ...(viewer.memberEmail ? { claimant_email: viewer.memberEmail } : {}),
      },
    });
    this.records.saveClaim(claim);
    this.record(viewer, claim.id, "claim_started", claim.current_step);
    return ok(this.view(claim), 201);
  }

  claim(id: string, viewer: ReimbursementStepsViewer): Result<ReimbursementClaimView> {
    const claim = this.readableClaim(id, viewer);
    return claim ? ok(this.view(claim)) : fail(404, NOT_FOUND);
  }

  updateClaim(
    id: string,
    patch: ReimbursementClaimPatch,
    viewer: ReimbursementStepsViewer,
  ): Result<ReimbursementClaimView> {
    const claim = this.ownClaim(id, viewer);
    if (!claim) {
      return fail(404, NOT_FOUND);
    }
    const next = applyClaimPatch(claim, patch, {
      now: this.host.now(),
      returnReasons: this.records.listReturnReasons(),
    });
    this.records.saveClaim(next);
    if (next.current_step !== claim.current_step) {
      this.record(viewer, next.id, "step_reached", next.current_step);
    }
    return ok(this.view(next));
  }

  confirmStep(
    id: string,
    step: string,
    viewer: ReimbursementStepsViewer,
  ): Result<ReimbursementConfirmResult> {
    const claim = this.ownClaim(id, viewer);
    if (!claim) {
      return fail(404, NOT_FOUND);
    }
    if (!isReimbursementStepId(step)) {
      return fail(400, "No such step.");
    }
    const result = confirmClaimStep(claim, step, {
      now: this.host.now(),
      returnReasons: this.records.listReturnReasons(),
    });
    if (!result.ok) {
      return ok({ confirmed: false, view: this.view(claim) });
    }
    this.records.saveClaim(result.claim);
    this.record(viewer, claim.id, "step_confirmed", step);
    if (result.claim.finished_at && !claim.finished_at) {
      this.record(viewer, claim.id, "claim_finished", step);
    } else if (result.claim.current_step !== claim.current_step) {
      this.record(viewer, claim.id, "step_reached", result.claim.current_step);
    }
    return ok({ confirmed: true, view: this.view(result.claim) });
  }

  /** The member pressed the Gmail or mail-app button. AdminBot only notes that it happened. */
  draftOpened(id: string, viewer: ReimbursementStepsViewer): Result<{ recorded: boolean }> {
    const claim = this.ownClaim(id, viewer);
    if (!claim) {
      return fail(404, NOT_FOUND);
    }
    this.record(viewer, claim.id, "draft_opened", claim.current_step);
    return ok({ recorded: !viewer.impersonated });
  }

  /**
   * Ask a lab admin to look at a finished claim. Records the request in AdminBot and nothing else:
   * no email, no message to finance. An edit after this takes the claim back out of the queue.
   */
  submitClaim(id: string, viewer: ReimbursementStepsViewer): Result<ReimbursementClaimView> {
    const claim = this.ownClaim(id, viewer);
    if (!claim) {
      return fail(404, NOT_FOUND);
    }
    if (!claim.finished_at) {
      return fail(409, "Finish every step before you submit the claim.");
    }
    if (filesInConcur(claim)) {
      return fail(
        409,
        "Internal DCS claims are filed in Concur, then you email the report reference to the finance office.",
      );
    }
    if (claim.submission?.status === "pending" || claim.submission?.status === "approved") {
      return ok(this.view(claim));
    }
    const next: ReimbursementClaim = {
      ...claim,
      submission: { status: "pending", submitted_at: this.host.now().toISOString() },
      updated_at: this.host.now().toISOString(),
    };
    this.records.saveClaim(next);
    return ok(this.view(next));
  }

  /** An admin approves a queued claim, or sends it back with a reason the member will see. */
  decideClaim(
    id: string,
    raw: unknown,
    viewer: ReimbursementStepsViewer,
  ): Result<ReimbursementClaimView> {
    if (!viewer.admin) {
      return fail(403, "Only an admin can approve or return a claim.");
    }
    const claim = this.records.getClaim(id);
    if (!claim || claim.submission?.status !== "pending") {
      return fail(404, "No such claim waiting for approval.");
    }
    const input = (raw ?? {}) as Record<string, unknown>;
    const decision = input.decision;
    if (decision !== "approve" && decision !== "return") {
      return fail(400, 'decision must be "approve" or "return".');
    }
    const note = typeof input.note === "string" ? input.note.trim().slice(0, NOTE_LIMIT) : "";
    if (decision === "return" && !note) {
      return fail(400, "Say why the claim is going back, so the member knows what to fix.");
    }
    const now = this.host.now().toISOString();
    const next: ReimbursementClaim = {
      ...claim,
      submission: {
        ...claim.submission,
        status: decision === "approve" ? "approved" : "returned",
        decided_at: now,
        decided_by: viewer.memberName,
        ...(note ? { note } : {}),
      },
      updated_at: now,
    };
    this.records.saveClaim(next);
    return ok(this.view(next));
  }

  deleteClaim(id: string, viewer: ReimbursementStepsViewer): Result<{ deleted: true }> {
    if (!this.ownClaim(id, viewer)) {
      return fail(404, NOT_FOUND);
    }
    this.records.deleteClaim(id);
    return ok({ deleted: true });
  }

  // --- the library -----------------------------------------------------------------------------

  library(): Result<ReimbursementLibrary> {
    return ok({
      examples: this.records.listExamples(),
      return_reasons: this.records.listReturnReasons(),
      config: this.records.config(),
    });
  }

  exampleFile(
    id: string,
  ): { example: ReimbursementApprovedExample; bytes: Uint8Array } | undefined {
    const example = this.records.listExamples().find((entry) => entry.id === id);
    const bytes = example ? this.records.exampleFile(id) : undefined;
    return example && bytes ? { example, bytes } : undefined;
  }

  uploadExample(
    raw: unknown,
    viewer: ReimbursementStepsViewer,
  ): Result<ReimbursementApprovedExample> {
    if (!viewer.admin) {
      return fail(403, ADMIN_ONLY);
    }
    const checked = validateApprovedExampleUpload(raw);
    if (!checked.ok) {
      return fail(400, checked.error);
    }
    const { bytes, ...upload } = checked.value;
    const example: ReimbursementApprovedExample = {
      id: `rx_${randomUUID()}`,
      ...upload,
      size_bytes: bytes.length,
      uploaded_by: viewer.memberName,
      uploaded_at: this.host.now().toISOString(),
    };
    this.records.saveExample(example, bytes);
    return ok(example, 201);
  }

  deleteExample(id: string, viewer: ReimbursementStepsViewer): Result<{ deleted: true }> {
    if (!viewer.admin) {
      return fail(403, ADMIN_ONLY);
    }
    return this.records.deleteExample(id) ? ok({ deleted: true }) : fail(404, "No such example.");
  }

  addReturnReason(
    raw: unknown,
    viewer: ReimbursementStepsViewer,
  ): Result<ReimbursementReturnReason> {
    if (!viewer.admin) {
      return fail(403, ADMIN_ONLY);
    }
    const checked = validateReturnReason(raw);
    if (!checked.ok) {
      return fail(400, checked.error);
    }
    const reason: ReimbursementReturnReason = {
      id: `rr_${randomUUID()}`,
      ...checked.value,
      recorded_by: viewer.memberName,
      recorded_at: this.host.now().toISOString(),
    };
    this.records.saveReturnReason(reason);
    return ok(reason, 201);
  }

  deleteReturnReason(id: string, viewer: ReimbursementStepsViewer): Result<{ deleted: true }> {
    if (!viewer.admin) {
      return fail(403, ADMIN_ONLY);
    }
    return this.records.deleteReturnReason(id)
      ? ok({ deleted: true })
      : fail(404, "No such returned reason.");
  }

  saveConfig(raw: unknown, viewer: ReimbursementStepsViewer): Result<ReimbursementStepsConfig> {
    if (!viewer.admin) {
      return fail(403, ADMIN_ONLY);
    }
    const input = (raw ?? {}) as Record<string, unknown>;
    const email = validateFinanceEmail(input.finance_email);
    if (!email.ok) {
      return fail(400, email.error);
    }
    const config = { finance_email: email.value };
    this.records.saveConfig(config);
    return ok(config);
  }

  usage(viewer: ReimbursementStepsViewer): Result<ReimbursementUsageReport> {
    if (!viewer.admin) {
      return fail(403, "Only an admin can see who uses the reimbursement prep.");
    }
    return ok(buildReimbursementUsageReport(this.records.listEvents()));
  }
}
