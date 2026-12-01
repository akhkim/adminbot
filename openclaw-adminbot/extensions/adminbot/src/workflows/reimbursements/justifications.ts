// The notes a member wrote for checks they could not meet, gathered for the summary and the email.
//
// A justification is stored against the item key it explains (see steps.ts), so it stays with its
// check across saves. Only notes that are still doing work are collected: once the receipt is
// fixed and the check passes, the old note would only confuse the finance office.
import type {
  ReimbursementStepEvaluation,
  ReimbursementStepId,
} from "../../contracts/reimbursement-steps.js";
import { reimbursementStep } from "./steps.js";

export type ReimbursementJustificationEntry = {
  step: ReimbursementStepId;
  step_title: string;
  key: string;
  rule_id?: string;
  /** The check, as the step shows it. */
  check: string;
  text: string;
};

export function collectJustifications(
  evaluations: readonly ReimbursementStepEvaluation[],
): ReimbursementJustificationEntry[] {
  return evaluations.flatMap((evaluation) =>
    evaluation.items
      .filter((item) => !item.passes && item.justification)
      .map((item) => {
        const entry: ReimbursementJustificationEntry = {
          step: evaluation.step,
          step_title: reimbursementStep(evaluation.step).title,
          key: item.key,
          check: item.title,
          text: item.justification!,
        };
        if (item.rule_id) {
          entry.rule_id = item.rule_id;
        }
        return entry;
      }),
  );
}

/** Plain-text block for the email and the summary file. Empty when there is nothing to explain. */
export function formatJustifications(entries: readonly ReimbursementJustificationEntry[]): string {
  if (entries.length === 0) {
    return "";
  }
  return [
    "Notes on items that do not fully meet the guidelines:",
    ...entries.map(
      (entry, index) =>
        `${index + 1}. ${entry.check}${entry.rule_id ? ` [${entry.rule_id}]` : ""}\n   ${entry.text.replace(/\s*\n\s*/gu, " ")}`,
    ),
  ].join("\n");
}
