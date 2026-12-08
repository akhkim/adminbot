// The reimbursement assistant and its packet generator.
//
// Cut from server.ts's handleAuthenticatedRoute. Each route states its audience with a guard
// decorator from guards.ts; the order below is the order the old if-chain tried them in.

import { createHmac, timingSafeEqual } from "node:crypto";
import {
  AdminBotReimbursementBlocked,
  type AdminBotReimbursementRequest,
} from "../../workflows/reimbursements/workflow.js";
import { readJson, readRecord, sendJson, sendServiceResult } from "../server.http.js";
import { memberOnly } from "./guards.js";
import { post, type Route } from "./router.js";

export const reimbursementsRoutes: readonly Route[] = [
  post("/reimbursements/converse", async ({ req, res, ctx }) => {
    if (!ctx.reimbursementWorkflow) {
      sendJson(res, 503, { error: { message: "reimbursement workflow is not configured" } });
      return;
    }
    const body = (await readJson(req)) as AdminBotReimbursementRequest;
    // The evidence flags drive the rule check, and this route is open to guests. A posted-back
    // draft keeps its evidence only when it is byte-for-byte a draft this server produced;
    // anything else loses its flags before the model sees it, so the model re-derives them from
    // the receipts instead of copying `true`s a client wrote.
    const prior = body.draft ? readRecord(body.draft) : undefined;
    const request: AdminBotReimbursementRequest = prior
      ? {
          ...body,
          draft:
            verifiedReimbursementDraft(ctx.reimbursementSigningKey, prior) ??
            withoutUncheckedEvidence(prior),
        }
      : body;
    const result = await ctx.reimbursementWorkflow.converse(request);
    sendJson(res, 200, {
      ...result,
      draft: signReimbursementDraft(ctx.reimbursementSigningKey, result.draft),
    });
  }),
  post(
    "/reimbursements/submit",
    memberOnly(async ({ req, res, ctx, principal }) => {
      const { service } = ctx;
      const body = readRecord(await readJson(req));
      const funder = String(body.funder ?? "");
      if (funder !== "DCS" && funder !== "MPI-IS") {
        sendJson(res, 400, { error: { message: "funder must be DCS or MPI-IS" } });
        return;
      }
      const artifacts = Array.isArray(body.artifacts)
        ? body.artifacts.flatMap((entry) => {
            const row = readRecord(entry);
            return typeof row.filename === "string" && typeof row.data_base64 === "string"
              ? [{ filename: row.filename, data_base64: row.data_base64 }]
              : [];
          })
        : [];
      const claimant = {
        claimant_name: typeof body.claimant_name === "string" ? body.claimant_name : "",
        claimant_email: typeof body.claimant_email === "string" ? body.claimant_email : "",
      };
      const proof = typeof body.submission_proof === "string" ? body.submission_proof : "";
      const expected = reimbursementPackageProof(
        ctx.reimbursementSigningKey,
        funder,
        artifacts,
        claimant,
      );
      if (
        !/^[a-f0-9]{64}$/u.test(proof) ||
        !timingSafeEqual(Buffer.from(proof), Buffer.from(expected))
      ) {
        sendJson(res, 422, {
          error: {
            message: "Generate and review the reimbursement forms again before sending them.",
          },
        });
        return;
      }
      sendServiceResult(
        res,
        await service.submitReimbursement({
          funder,
          memberId: principal.member.id,
          artifacts,
          claimantName: claimant.claimant_name,
          claimantEmail: claimant.claimant_email,
          ...(body.claimant_route === "internal" || body.claimant_route === "external"
            ? { claimantRoute: body.claimant_route }
            : {}),
          ...(typeof body.trip_title === "string" ? { tripTitle: body.trip_title } : {}),
        }),
      );
    }),
  ),
  post("/reimbursements/generate", async ({ req, res, ctx }) => {
    if (!ctx.reimbursementWorkflow) {
      sendJson(res, 503, { error: { message: "reimbursement workflow is not configured" } });
      return;
    }
    const body = (await readJson(req)) as AdminBotReimbursementRequest;
    // Forms are generated only from a draft this server checked, unchanged since. Without this,
    // a client could post any evidence flags it liked and generate forms that "passed" a check
    // nothing ran.
    const draft = verifiedReimbursementDraft(ctx.reimbursementSigningKey, readRecord(body.draft));
    if (!draft) {
      sendJson(res, 422, {
        error: {
          message:
            "This draft was not checked by AdminBot, or changed after the check. Ask AdminBot to check the package again.",
        },
      });
      return;
    }
    const draftFunder = typeof draft.funder === "string" ? draft.funder : undefined;
    if (body.funder !== undefined && body.funder !== draftFunder) {
      sendJson(res, 422, {
        error: { message: "The funder does not match the checked draft. Check the package again." },
      });
      return;
    }
    try {
      const generated = await ctx.reimbursementWorkflow.generate({
        draft,
        ...(draftFunder === "DCS" || draftFunder === "MPI-IS" ? { funder: draftFunder } : {}),
      });
      const funder = draftFunder;
      const claimant = {
        claimant_name: typeof draft.claimant_name === "string" ? draft.claimant_name : "",
        claimant_email: typeof draft.claimant_email === "string" ? draft.claimant_email : "",
      };
      sendJson(res, 200, {
        ...generated,
        ...(funder === "DCS" || funder === "MPI-IS"
          ? {
              submission_proof: reimbursementPackageProof(
                ctx.reimbursementSigningKey,
                funder,
                generated.artifacts,
                claimant,
              ),
              ...claimant,
            }
          : {}),
      });
    } catch (error) {
      // A blocked package is an answer, not a fault: 422 with the report, so the page can name
      // every rule that failed and what to supply. Letting this fall through to a 500 would tell
      // the claimant only that something went wrong, which is the state the check exists to end.
      if (error instanceof AdminBotReimbursementBlocked) {
        sendJson(res, 422, { error: { message: error.message }, check: error.check });
        return;
      }
      throw error;
    }
  }),
];

/**
 * Binds the generated files to the funder and to the claimant named in the forms, so a member
 * cannot submit a package generated for somebody else under their own account: the service
 * compares this claimant with the signed-in member before it queues anything.
 */
export function reimbursementPackageProof(
  key: Buffer,
  funder: "DCS" | "MPI-IS",
  artifacts: Array<{ filename: string; data_base64: string }>,
  claimant: { claimant_name: string; claimant_email: string },
): string {
  return createHmac("sha256", key)
    .update(
      JSON.stringify({
        funder,
        artifacts: artifacts.map(({ filename, data_base64 }) => ({ filename, data_base64 })),
        claimant_name: claimant.claimant_name,
        claimant_email: claimant.claimant_email,
      }),
    )
    .digest("hex");
}

const DRAFT_PROOF_FIELD = "draft_proof";

/** JSON with object keys sorted at every depth, so the proof survives a client's round trip. */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(canonicalJson).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, entry]) => `${JSON.stringify(k)}:${canonicalJson(entry)}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function withoutDraftProof(draft: Record<string, unknown>): Record<string, unknown> {
  const { [DRAFT_PROOF_FIELD]: _proof, ...rest } = draft;
  return rest;
}

function withoutUncheckedEvidence(draft: Record<string, unknown>): Record<string, unknown> {
  const { evidence: _evidence, ...rest } = withoutDraftProof(draft);
  return rest;
}

function draftProof(key: Buffer, draft: Record<string, unknown>): string {
  return createHmac("sha256", key)
    .update("reimbursement-draft\n")
    .update(canonicalJson(withoutDraftProof(draft)))
    .digest("hex");
}

/** Stamps a draft the check just ran on, so a later request can show it is unchanged. */
export function signReimbursementDraft(
  key: Buffer,
  draft: Record<string, unknown>,
): Record<string, unknown> {
  const clean = withoutDraftProof(draft);
  return { ...clean, [DRAFT_PROOF_FIELD]: draftProof(key, clean) };
}

/** The draft without its proof when the proof is valid; undefined for anything else. */
export function verifiedReimbursementDraft(
  key: Buffer,
  draft: Record<string, unknown>,
): Record<string, unknown> | undefined {
  const proof = draft[DRAFT_PROOF_FIELD];
  if (typeof proof !== "string" || !/^[a-f0-9]{64}$/u.test(proof)) {
    return undefined;
  }
  const expected = draftProof(key, draft);
  return timingSafeEqual(Buffer.from(proof), Buffer.from(expected))
    ? withoutDraftProof(draft)
    : undefined;
}
