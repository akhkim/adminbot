// Who uses the step-by-step prep and where they stop.
//
// The existing tab-visit log says a member opened the reimbursements tab; it cannot say they gave
// up at the hotel step. These events can, and the report reads them as a funnel: the number of
// claims that reached each step, so the drop-off is the fall from one step to the next.
import {
  REIMBURSEMENT_STEP_IDS,
  type ReimbursementStepId,
  type ReimbursementUsageEvent,
  type ReimbursementUsageReport,
  type ReimbursementUsageRow,
} from "../../contracts/reimbursement-steps.js";

function stepIndex(step: ReimbursementStepId | undefined): number {
  return step ? REIMBURSEMENT_STEP_IDS.indexOf(step) : -1;
}

export function buildReimbursementUsageReport(
  events: readonly ReimbursementUsageEvent[],
): ReimbursementUsageReport {
  const furthestByClaim = new Map<string, number>();
  const finishedClaims = new Set<string>();
  const members = new Map<
    string,
    ReimbursementUsageRow & { claims: Set<string>; finished: Set<string> }
  >();
  let draftsOpened = 0;

  for (const event of events) {
    const reached = event.kind === "claim_started" ? 0 : stepIndex(event.step);
    if (event.kind === "claim_finished") {
      finishedClaims.add(event.claim_id);
      furthestByClaim.set(event.claim_id, REIMBURSEMENT_STEP_IDS.length - 1);
    } else if (reached >= 0) {
      furthestByClaim.set(
        event.claim_id,
        Math.max(furthestByClaim.get(event.claim_id) ?? 0, reached),
      );
    }
    if (event.kind === "draft_opened") {
      draftsOpened += 1;
    }

    const row = members.get(event.member_id) ?? {
      member_id: event.member_id,
      member_name: event.member_name,
      claims_started: 0,
      claims_finished: 0,
      drafts_opened: 0,
      last_seen_at: event.at,
      claims: new Set<string>(),
      finished: new Set<string>(),
    };
    row.member_name = event.member_name || row.member_name;
    row.claims.add(event.claim_id);
    if (event.kind === "claim_finished") {
      row.finished.add(event.claim_id);
    }
    if (event.kind === "draft_opened") {
      row.drafts_opened += 1;
    }
    if (event.at > row.last_seen_at) {
      row.last_seen_at = event.at;
    }
    members.set(event.member_id, row);
  }

  const rows = [...members.values()].map(({ claims, finished, ...row }): ReimbursementUsageRow => {
    const open = [...claims].filter((claim) => !finished.has(claim));
    const furthest = Math.max(-1, ...open.map((claim) => furthestByClaim.get(claim) ?? 0));
    const counted: ReimbursementUsageRow = Object.assign(row, {
      claims_started: claims.size,
      claims_finished: finished.size,
    });
    if (furthest >= 0) {
      counted.furthest_step = REIMBURSEMENT_STEP_IDS[furthest];
    }
    return counted;
  });
  rows.sort((a, b) => b.last_seen_at.localeCompare(a.last_seen_at));

  const reachedIndexes = [...furthestByClaim.values()];
  return {
    members: rows,
    funnel: REIMBURSEMENT_STEP_IDS.map((step, index) => ({
      step,
      claims: reachedIndexes.filter((reached) => reached >= index).length,
    })),
    claims_started: furthestByClaim.size,
    claims_finished: finishedClaims.size,
    drafts_opened: draftsOpened,
  };
}
